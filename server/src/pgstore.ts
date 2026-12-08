// Implementação PostgreSQL do Store.
// SEGURANÇA: nomes de tabelas e colunas vêm exclusivamente de resources.ts;
// todos os valores do usuário entram como parâmetros ($1, $2...).
import type { PoolClient } from 'pg';
import { isDbConnected, pool, query, withTransaction } from './db';
import { CronLeaseLostError, assertCurrentLeaseAlive, currentCronLease, leaseHeldSql } from './cronLock';
import { HttpError } from './errors';
import { COLUNAS_AUTENTICACAO, columnsOf, getResource, type Resource } from './resources';
import { alvosDeBusca, campoPorDigitos, digitosDe, idDoTermo, termosDeBusca } from './busca';
import { hashCadeiaAuditoria, normalizarPayloadAuditoria, verificarCadeiaAuditoria } from './auditChain';
import { valorizarEstoque } from './valorizacao';
import {
  LIMITE_IDS_POR_VINCULO,
  VINCULOS_LOGICOS,
  acaoDeCodigo,
  acaoMaisForte,
  citarIdentificador,
  identificadorSeguro,
  type AcaoReferencial,
  type RelacaoDependente,
} from './dependencias';
import { EMPRESA_PADRAO, temEscopoEmpresa, type EscopoEmpresa } from './empresa';
import { sqlCivil } from './fuso';
import {
  labelOf,
  type AuditEntry,
  type AuditoriaVerificacao,
  type DashboardData,
  type FileMeta,
  type ListParams,
  type ListResult,
  type Option,
  type Payload,
  type RateState,
  type Row,
  type Sessao,
  type Store,
  type TransactionOptions,
  type Tx,
} from './store';

function q(text: string, params: unknown[] = [], tx?: Tx) {
  return tx ? tx.query(text, params as any[]) : query(text, params);
}

/** Acrescenta fencing do lease vigente na cláusula WHERE da escrita. */
function comFencing(sqlWhere: string, params: unknown[]): { sql: string; params: unknown[] } {
  const held = leaseHeldSql(params.length + 1);
  if (!held) return { sql: sqlWhere, params };
  return { sql: `${sqlWhere} AND ${held.sql}`, params: [...params, ...held.params] };
}

async function recusarSeLeasePerdido<T>(resultado: T, vazio: boolean): Promise<T> {
  if (!vazio || !currentCronLease()) return resultado;
  await assertCurrentLeaseAlive();
  return resultado;
}

/**
 * Serializa campos JSON/JSONB para o driver `pg`.
 *
 * O driver converte ARRAY JavaScript em literal de array Postgres (`{000}`),
 * que não é JSON válido: gravar `['000']` em uma coluna JSONB falha com
 * SQLSTATE 22P02 ("invalid input syntax for type json") — era exatamente o que
 * acontecia com `divergencias_conferencia.lido/faltando/sobrando/esperado` e a
 * conferência reprovada respondia 400 sem persistir a divergência (AUD-02).
 *
 * O mecanismo já adotado no projeto é entregar TEXTO JSON ao driver
 * (`JSON.stringify` na auditoria e no payload fiscal). Aqui o store faz o mesmo
 * para todo campo `type: 'json'`: objetos e arrays são serializados uma única
 * vez; strings chegam já serializadas (padrão fiscal) e seguem como estão;
 * null/undefined continuam NULL. Leitura devolve o JSONB já parseado pelo
 * driver — nada muda no formato do domínio.
 */
function parametroJson(field: { type: string } | undefined, valor: unknown): unknown {
  if (valor === null || valor === undefined) return valor;
  if (field?.type === 'json' && typeof valor === 'object') return JSON.stringify(valor);
  return valor;
}

/** Índice nome → campo do recurso, para decidir a serialização por coluna. */
function camposPorNome(r: Resource): Map<string, { type: string }> {
  return new Map(r.fields.map((f) => [f.name, f as { type: string }]));
}

/** Valida a empresa do produto e resolve, se informado, o Local canônico. */
async function canonicalInsumoEmpresa(insumoId: number, empresaId: number | undefined, tx?: Tx): Promise<number> {
  const res = await q(
    'SELECT empresa_id FROM insumos WHERE id = $1 AND ($2::integer IS NULL OR empresa_id = $2)',
    [insumoId, empresaId ?? null],
    tx
  );
  const dono = res.rows[0] ? Number(res.rows[0].empresa_id ?? EMPRESA_PADRAO) : null;
  if (dono === null || (empresaId !== undefined && Number(empresaId) !== dono)) {
    throw new HttpError(404, 'Insumo não encontrado.');
  }
  return dono;
}

async function canonicalStockCell(
  produtoId: number,
  tamanhoId: number | null,
  local: string,
  localId: number | null | undefined,
  empresaId: number | undefined,
  tx?: Tx
): Promise<{ empresaId: number; local: string; localId: number }> {
  const prod = await q(
    'SELECT empresa_id FROM produtos WHERE id = $1 AND ($2::integer IS NULL OR empresa_id = $2)',
    [produtoId, empresaId ?? null],
    tx
  );
  if (!prod.rows[0]) throw new HttpError(404, 'Produto não encontrado.');
  const dono = Number(prod.rows[0].empresa_id ?? EMPRESA_PADRAO);
  if (empresaId !== undefined && Number(empresaId) !== dono) throw new HttpError(404, 'Produto não encontrado.');
  if (localId === undefined || localId === null || !Number.isInteger(Number(localId)) || Number(localId) <= 0) {
    throw new HttpError(409, 'A movimentação exige um local canônico identificado por ID.');
  }
  const loc = await q('SELECT nome FROM locais WHERE id = $1 AND empresa_id = $2', [localId, dono], tx);
  if (!loc.rows[0]) throw new HttpError(404, 'Local não encontrado.');
  const nome = String(loc.rows[0].nome);
  const celulas = await q(
    `SELECT id, local_id, local FROM estoques
      WHERE empresa_id = $1 AND produto_id = $2
        AND tamanho_id IS NOT DISTINCT FROM $3
        AND (local_id = $5 OR (local_id IS NULL AND local = $4))
      LIMIT 2`,
    [dono, produtoId, tamanhoId, nome, localId],
    tx
  );
  if (celulas.rows.length > 1) throw new HttpError(409, 'Há saldos duplicados para este produto/tamanho/local. Nenhuma movimentação foi aplicada.');
  const existente = celulas.rows[0];
  if (existente && (existente.local_id === null || existente.local_id === undefined || Number(existente.local_id) !== Number(localId) || String(existente.local) !== nome)) {
    throw new HttpError(409, 'O saldo existente não possui vínculo canônico compatível. Nenhuma movimentação foi aplicada.');
  }
  return { empresaId: dono, local: nome, localId: Number(localId) };
}

/** Traduz erros do Postgres para mensagens amigáveis. */
export function translatePgError(e: any, r?: Resource): HttpError | null {
  if (!e || typeof e.code !== 'string') return null;
  switch (e.code) {
    case 'P2001':
      return new HttpError(409, 'Período financeiro fechado: reabra-o antes de alterar este movimento.', undefined, 'PERIODO_FECHADO');
    case '23505': {
      // unique_violation — descobre o campo pelo nome do constraint / detail
      const constraint = String(e.constraint || e.detail || '');
      if (r?.key === 'clientes' && /clientes_documento/i.test(constraint)) {
        // Índice parcial uq_clientes_documento_empresa (documento único por empresa).
        return new HttpError(409, 'Já existe um cliente cadastrado com este CPF ou CNPJ.', { cnpj_cpf: 'Já cadastrado' }, 'cliente_duplicado');
      }
      // Representantes: dois índices únicos por empresa (migration 0021) —
      // CPF (`uq_representantes_cpf_empresa`) e vínculo com o usuário do
      // sistema (`uq_representantes_usuario_empresa`). A regra é do BANCO; aqui
      // só traduzimos a violação em mensagem clara, apontando o campo certo.
      if (r?.key === 'representantes' && /representantes_cpf/i.test(constraint)) {
        return new HttpError(
          409,
          'Já existe um representante cadastrado com este CPF nesta empresa.',
          { cpf: 'Já cadastrado' },
          'representante_duplicado'
        );
      }
      if (r?.key === 'representantes' && /representantes_usuario/i.test(constraint)) {
        return new HttpError(
          409,
          'Este usuário do sistema já está vinculado a outro representante nesta empresa.',
          { usuario_id: 'Já vinculado' },
          'representante_usuario_duplicado'
        );
      }
      if (r?.key === 'fornecedores' && /fornecedores_documento/i.test(constraint)) {
        // Índice parcial uq_fornecedores_documento_empresa (documento único por
        // empresa) — o MESMO tratamento do espelho (clientes): mensagem clara e
        // erro apontado no campo `cnpj` do formulário.
        return new HttpError(409, 'Já existe um fornecedor cadastrado com este CNPJ ou CPF.', { cnpj: 'Já cadastrado' }, 'fornecedor_duplicado');
      }
      const field = r?.fields.find((f) => (f.unique || f.uniqueEmpresa) && constraint.includes(f.name));
      if (r?.key === 'estoques' && /estoques/i.test(constraint)) {
        return new HttpError(409, 'Já existe saldo para este produto, tamanho e local. Edite o registro existente ou lance uma movimentação.');
      }
      const label = field?.label || 'valor';
      return new HttpError(409, `Já existe um registro com este ${label.toLowerCase()}.`, field ? { [field.name]: 'Já cadastrado' } : undefined);
    }
    case '23503': {
      // foreign_key_violation
      if (/update or delete/i.test(e.message)) {
        return new HttpError(409, 'Este registro está em uso em outro módulo e não pode ser excluído. Você pode desativá-lo.');
      }
      const field = r?.fields.find((f) => f.type === 'ref' && String(e.constraint || e.detail || '').includes(f.name));
      return new HttpError(400, `${field?.label || 'Referência'} inválida: o registro selecionado não existe.`, field ? { [field.name]: 'Registro não encontrado' } : undefined);
    }
    case '23502':
      return new HttpError(400, `O campo "${e.column}" é obrigatório.`);
    case '23514':
      // check_violation — uma regra de consistência do banco recusou os valores
      // (ex.: quantidade negativa). É erro de NEGÓCIO, não de servidor: responder
      // 500 escondia a causa e vazava o nome do constraint quando o erro subia.
      // A mensagem não cita tabela/constraint — quem precisa do detalhe é o log.
      return new HttpError(
        409,
        'Os valores informados violam uma regra de consistência do sistema e nada foi gravado. Confira os campos e tente novamente.'
      );
    case '40001':
    case '40P01':
      // serialization_failure / deadlock_detected — duas transações disputaram
      // as mesmas linhas (ex.: duas saídas do mesmo saldo). Não é falha do
      // servidor: é conflito de concorrência, e nada foi gravado. Sem esta
      // tradução o usuário via 500 numa operação que apenas perdeu a corrida.
      return new HttpError(
        409,
        'Outra operação alterou estes dados ao mesmo tempo. Nada foi gravado — confira os valores e tente novamente.'
      );
    case '22P02':
    case '22003':
    case '22007':
    case '22008':
      return new HttpError(400, 'Valor inválido em um dos campos.');
    case '42P01':
      return new HttpError(500, 'Tabela não encontrada no banco. Execute db/schema.sql.');
    case '42703': {
      const col =
        e.column ||
        (String(e.message || '').match(/column "?([a-z0-9_.]+)"?/i) || [])[1];
      return new HttpError(
        500,
        col
          ? `Coluna "${col}" não encontrada no banco. Execute db/schema.sql para migrar.`
          : 'Coluna não encontrada no banco. Execute db/schema.sql para migrar.'
      );
    }
    default:
      return null;
  }
}


/**
 * Mapeia as colunas de uma FK para os valores do registro-alvo.
 * Só são aceitas referências a `id` e `empresa_id` (o padrão do schema); uma
 * constraint que aponte para outra coluna é ignorada — nunca inventamos valor.
 */
function mapaDeValores(
  colunasDependente: string[],
  colunasAlvo: string[],
  id: number,
  empresaId: number
): Record<string, number> | null {
  const mapa: Record<string, number> = {};
  for (let i = 0; i < colunasDependente.length; i++) {
    const alvo = colunasAlvo[i];
    const dependente = colunasDependente[i];
    if (alvo === 'id') mapa[dependente] = id;
    else if (alvo === 'empresa_id') mapa[dependente] = empresaId;
    else return null;
  }
  return Object.keys(mapa).length ? mapa : null;
}

function refJoins(r: Resource) {
  const refs = r.fields.filter((f) => f.type === 'ref' && f.ref && getResource(f.ref));
  const selects: string[] = [];
  const joins: string[] = [];
  refs.forEach((f, i) => {
    const target = getResource(f.ref!)!;
    const alias = `r${i}`;
    const labelExpr =
      target.labelFields.length === 1 && target.labelFields[0] === 'id'
        ? `('#' || ${alias}.id)`
        : `concat_ws(' — ', ${target.labelFields.map((lf) => `NULLIF(${alias}.${lf}::text, '')`).join(', ')})`;
    selects.push(`${labelExpr} AS ${f.name}__label`);
    const colorField = target.fields.find((tf) => tf.type === 'color');
    if (colorField) selects.push(`${alias}.${colorField.name} AS ${f.name}__color`);
    joins.push(`LEFT JOIN ${target.table} ${alias} ON ${alias}.id = t.${f.name}`);
  });
  return { selects, joins, refs };
}

function orderClause(r: Resource, p: ListParams): string {
  // `id` é ordenável (ver memdb.ts): trilhas de eventos pedem sort: 'id'.
  const cols = new Set(columnsOf(r).map((f) => f.name).concat('id'));
  const sort = p.sort && cols.has(p.sort) ? p.sort : r.orderBy?.field && cols.has(r.orderBy.field) ? r.orderBy.field : 'id';
  const dir = (p.dir || r.orderBy?.dir || 'asc').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
  return `ORDER BY t.${sort} ${dir} NULLS LAST, t.id DESC`;
}

function searchClause(r: Resource, qtext: string | undefined, params: unknown[], refs: ReturnType<typeof refJoins>['refs'], filter?: Record<string, unknown>): string {
  const conds: string[] = [];
  // Filtros de igualdade (somente colunas reais do recurso)
  const cols = new Set(columnsOf(r).map((f) => f.name));
  const dateCols = new Set(r.fields.filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => f.name));
  // Faixa numérica (ex.: preço, custo, estoque): f.preco_venda_min / _max.
  const numCols = new Set(r.fields.filter((f) => ['integer', 'number', 'money', 'percent'].includes(f.type)).map((f) => f.name));
  for (const [k, v] of Object.entries(filter || {})) {
    if (v === undefined || v === null || v === '') continue;
    // Intervalo de datas: f.<campo>_de / f.<campo>_ate (ex.: f.data_de, f.data_ate)
    const mDate = /^(.*?)_(de|ate)$/.exec(k);
    if (mDate && dateCols.has(mDate[1]) && typeof v === 'string') {
      const dia = v.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) continue;
      if (mDate[2] === 'de') {
        params.push(dia);
        conds.push(`t.${mDate[1]} >= $${params.length}::date`);
      } else {
        const d = new Date(`${dia}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + 1);
        params.push(d.toISOString().slice(0, 10));
        conds.push(`t.${mDate[1]} < $${params.length}::date`);
      }
      continue;
    }
    // Faixa numérica: f.<campo>_min / f.<campo>_max (ex.: f.preco_venda_min).
    const mNum = /^(.*?)_(min|max)$/.exec(k);
    if (mNum && numCols.has(mNum[1])) {
      const n = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n)) continue;
      params.push(n);
      conds.push(`t.${mNum[1]} ${mNum[2] === 'min' ? '>=' : '<='} $${params.length}`);
      continue;
    }
    if (!cols.has(k)) continue;
    // Conjunto de igualdade: `{ sale_id: [idA, idB] }` → `sale_id = ANY($n)`.
    // Permite recortar um recurso SEM `empresa_id` (ex.: `sale_items`, cujo
    // tenant vem de `sales`) no próprio SQL, pelo conjunto de ids da empresa —
    // nenhuma linha de outra empresa é lida para depois ser descartada em JS.
    if (Array.isArray(v)) {
      if (!v.length) {
        conds.push('FALSE');
        continue;
      }
      params.push(v);
      conds.push(`t.${k} = ANY($${params.length})`);
      continue;
    }
    params.push(v);
    conds.push(`t.${k} = $${params.length}`);
  }
  const term = (qtext || '').trim();
  if (!term) return conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  // Cada termo é um AND; dentro do termo, OR entre os campos pesquisáveis. Os
  // alvos vêm de `searchFields` (ou, sem ele, de todo campo com `search: true`)
  // e só entram no SQL nomes de coluna reais — o valor é sempre parâmetro.
  const alvos = alvosDeBusca(r);
  // Documento/telefone: a consulta INTEIRA é comparada só pelos dígitos, então
  // "(62) 99123-4567" casa com "62991234567". Um parâmetro único, fora do laço
  // de termos, porque a pontuação quebra a consulta em termos sem sentido
  // ("(62)" tem 2 dígitos) — a via textual não acharia o telefone.
  const digitosConsulta = digitosDe(term);
  let digitosIdx = 0;
  if (digitosConsulta.length >= 3 && alvos.some((a) => a.tipo === 'coluna' && campoPorDigitos(a.campo))) {
    params.push(`%${digitosConsulta}%`);
    digitosIdx = params.length;
  }
  for (const termo of termosDeBusca(term)) {
    params.push(`%${termo}%`);
    const idx = params.length;
    const parts: string[] = [];
    for (const alvo of alvos) {
      if (alvo.tipo === 'coluna') {
        parts.push(`t.${alvo.coluna}::text ILIKE $${idx}`);
        if (digitosIdx > 0 && campoPorDigitos(alvo.campo)) {
          parts.push(`regexp_replace(COALESCE(t.${alvo.coluna}::text, ''), '[^0-9]', '', 'g') LIKE $${digitosIdx}`);
        }
        continue;
      }
      const alvoRef = getResource(alvo.ref)!;
      const i = refs.findIndex((f) => f.ref === alvo.ref);
      if (i >= 0) {
        // Todo label do recurso referenciado continua pesquisável (o rótulo
        // exibido é a concatenação deles).
        for (const lf of alvoRef.labelFields) parts.push(`r${i}.${lf}::text ILIKE $${idx}`);
      }
    }
    // ID exato: só o termo puramente numérico, dentro da faixa de int32, e
    // SEMPRE como parâmetro — nunca concatenado no SQL.
    const id = idDoTermo(termo);
    if (id !== null) {
      params.push(id);
      parts.push(`t.id = $${params.length}`);
    }
    if (parts.length) conds.push(`(${parts.join(' OR ')})`);
  }
  return conds.length ? `WHERE ${conds.join(' AND ')}` : '';
}

/** Colunas secretas que nunca saem em consultas genéricas da API. */
const COLUNAS_SECRETAS = new Set(['t.senha_hash', 't.mfa_secret', 't.convite_token_hash', 't.reset_token_hash', 't.dados', 't.thumb']);

// STOREFRONT ENTERPRISE: alt_text/ativo/variante_id são aditivos (migration em
// db/schema.sql). `ativo` e `variante_id` NÃO entram na cláusula WHERE aqui — o
// filtro de mídia inativa fica em uploads.ts e funciona igual nos dois stores.
const FILE_META_COLS = 'id, recurso, registro_id, nome, mime, tamanho_bytes, url, thumb_url, externo_id, token, principal, ordem, alt_text, ativo, variante_id, criado_em';

export class PgStore implements Store {
  readonly kind = 'postgres' as const;

  transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TransactionOptions): Promise<T> {
    return withTransaction((client: PoolClient) => fn(client), options?.isolation || 'read committed');
  }

  async list(r: Resource, p: ListParams, tx?: Tx): Promise<ListResult> {
    const { selects, joins, refs } = refJoins(r);
    const params: unknown[] = [];
    const where = searchClause(r, p.q, params, refs, p.filter);
    const cols = columnsOf(r)
      .map((f) => `t.${f.name}`)
      .concat(['t.id'])
      .filter((c, i, a) => a.indexOf(c) === i)
      .filter((c) => !COLUNAS_SECRETAS.has(c));
    const selectList = [...cols, ...selects].join(', ');
    const from = `FROM ${r.table} t ${joins.join(' ')} ${where}`;

    const offset = (p.page - 1) * p.pageSize;
    // PERF-06 — uma única consulta entrega página + total.
    //
    // COUNT(*) OVER() calcula o total antes do LIMIT/OFFSET, evitando abrir
    // duas consultas simultâneas por listagem. A rota da grade chama várias
    // listagens em paralelo; reduzir cada uma a uma ida diminui a pressão no
    // pool e no compute do Neon sem alterar filtros, ordenação ou paginação.
    //
    // Página fora do intervalo: como não há linha para carregar o total da
    // janela, faz-se COUNT separado somente nesse caso. As listagens da grade
    // usam page=1 e nunca precisam desse fallback.
    const rowsRes = await q(
      `SELECT ${selectList}, COUNT(*) OVER() AS "__total" ${from} ${orderClause(r, p)} LIMIT ${p.pageSize} OFFSET ${offset}`,
      params,
      tx
    );
    let total = Number(rowsRes.rows[0]?.__total ?? 0);
    const rows = rowsRes.rows.map((row) => {
      const { __total: _total, ...data } = row;
      return data;
    });
    if (rowsRes.rows.length === 0 && offset > 0) {
      const totalRes = await q(`SELECT COUNT(*)::int AS total ${from}`, params, tx);
      total = Number(totalRes.rows[0]?.total ?? 0);
    }
    return { rows, total, page: p.page, pageSize: p.pageSize };
  }

  /**
   * Leitura interna do chat: retorna apenas os campos necessários, sem passar
   * pela projeção pública que remove `auditoria.dados`. O tenant e o recurso
   * são filtros obrigatórios no SQL.
   */
  async listChatMessages(empresaId: number, limit = 5000): Promise<Row[]> {
    const limite = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || 5000)));
    const res = await q(
      `SELECT id, data, dados, empresa_id
         FROM auditoria
        WHERE empresa_id = $1 AND recurso = 'chat'
        ORDER BY data DESC, id DESC
        LIMIT $2`,
      [empresaId, limite]
    );
    return res.rows as Row[];
  }

  async get(r: Resource, id: number, tx?: Tx): Promise<Row | null> {
    const { selects, joins } = refJoins(r);
    const cols = columnsOf(r)
      .map((f) => `t.${f.name}`)
      .concat(['t.id'])
      .filter((c, i, a) => a.indexOf(c) === i)
      .filter((c) => !COLUNAS_SECRETAS.has(c));
    const res = await q(
      `SELECT ${[...cols, ...selects].join(', ')} FROM ${r.table} t ${joins.join(' ')} WHERE t.id = $1`,
      [id],
      tx
    );
    return res.rows[0] ?? null;
  }

  async lockRow(r: Resource, id: number, tx?: Tx): Promise<boolean> {
    if (!tx) throw new Error('lockRow exige uma transação PostgreSQL ativa.');
    const res = await q(`SELECT id FROM ${r.table} WHERE id = $1 FOR UPDATE`, [id], tx);
    return res.rows.length > 0;
  }

  async webhookDeliveryOwnershipRows(
    webhookId: number, tx?: Tx
  ): Promise<Array<{ id: number; empresa_id: number | null }>> {
    if (!tx) throw new Error('webhookDeliveryOwnershipRows exige uma transação PostgreSQL ativa.');
    const rows = await q(
      `SELECT id, empresa_id FROM webhook_entregas
        WHERE webhook_id = $1 ORDER BY id ASC FOR UPDATE`,
      [webhookId],
      tx
    );
    return rows.rows.map((row) => ({
      id: Number(row.id),
      empresa_id: row.empresa_id === null || row.empresa_id === undefined ? null : Number(row.empresa_id),
    }));
  }

  async webhookDeliveryRetentionBatch(
    webhookId: number, empresaId: number | null, limit: number
  ): Promise<{ ids: number[]; total: number }> {
    const res = await q(
      `SELECT id, COUNT(*) OVER()::int AS total
         FROM webhook_entregas
        WHERE webhook_id = $1 AND empresa_id IS NOT DISTINCT FROM $2
        ORDER BY id ASC LIMIT $3`,
      [webhookId, empresaId, limit]
    );
    return {
      ids: res.rows.map((row) => Number(row.id)),
      total: Number(res.rows[0]?.total ?? 0),
    };
  }

  async options(r: Resource, tx?: Tx): Promise<Option[]> {
    const cols = ['id', ...r.labelFields.filter((f) => f !== 'id')];
    const hasAtivo = r.fields.some((f) => f.name === 'ativo');
    const order = r.orderBy?.field && columnsOf(r).some((f) => f.name === r.orderBy!.field) ? r.orderBy.field : cols[1] || 'id';
    const res = await q(
      `SELECT ${cols.join(', ')}${hasAtivo ? ', ativo' : ''} FROM ${r.table} ORDER BY ${order} ${r.orderBy?.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, id LIMIT 2000`,
      [],
      tx
    );
    return res.rows.map((row: Row) => ({
      value: row.id,
      label: labelOf(r, row) + (hasAtivo && row.ativo === false ? ' (inativo)' : ''),
    }));
  }

  async findOneWhere(r: Resource, where: Payload, tx?: Tx): Promise<Row | null> {
    // Colunas de autenticação (convite_token_hash, reset_token_hash etc.) são
    // graváveis via API interna e precisam ser consultáveis por ela — o fluxo de
    // convite/redefinição depende exatamente disso. Sem elas o filtro ficava vazio
    // e o método retornava null, invalidando TODO convite/link em produção.
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    const keys = Object.keys(where).filter((k) => allowed.has(k) || k === 'id');
    if (!keys.length) return null;
    const params: unknown[] = [];
    const cond = keys.map((k) => {
      const value = where[k];
      if (value === null || value === undefined) return `${k} IS NULL`;
      params.push(value);
      return `${k} = $${params.length}`;
    }).join(' AND ');
    const res = await q(`SELECT * FROM ${r.table} WHERE ${cond} LIMIT 1`, params, tx);
    return res.rows[0] ?? null;
  }

  async findManyByIds(r: Resource, ids: number[], empresaId?: number, tx?: Tx): Promise<Row[]> {
    const alvos = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (!alvos.length) return [];
    const params: unknown[] = [alvos];
    const predicates = ['id = ANY($1)'];
    if (temEscopoEmpresa(r) && empresaId !== undefined) {
      params.push(empresaId);
      predicates.push(`empresa_id = $${params.length}`);
    }
    const res = await q(`SELECT * FROM ${r.table} WHERE ${predicates.join(' AND ')}`, params, tx);
    return res.rows;
  }

  async countWhere(r: Resource, where: Payload, tx?: Tx): Promise<number> {
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    const keys = Object.keys(where).filter((k) => allowed.has(k) || k === 'id');
    const params: unknown[] = [];
    const predicates = keys.map((k) => {
      const value = where[k];
      if (value === null || value === undefined) return `${k} IS NULL`;
      params.push(value);
      return `${k} = $${params.length}`;
    });
    const cond = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
    const res = await q(`SELECT COUNT(*)::int AS n FROM ${r.table} ${cond}`, params, tx);
    return res.rows[0]?.n ?? 0;
  }

  /**
   * UTILIZAÇÃO AGREGADA — GROUP BY em UMA consulta para a página inteira.
   * Nenhum N+1: a contagem de todos os registros vem de uma só ida ao banco.
   * `coluna` e a tabela vêm do METADADO do recurso (nunca do input do usuário)
   * e ainda passam por `identificadorSeguro`; os ids entram como parâmetro.
   */
  async countByColumn(r: Resource, coluna: string, ids: number[], empresaId?: number, tx?: Tx): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const alvos = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
    if (!alvos.length) return out;
    const colunasReais = new Set(columnsOf(r).map((f) => f.name));
    if (!colunasReais.has(coluna) || !identificadorSeguro(coluna) || !identificadorSeguro(r.table)) return out;
    const params: unknown[] = [alvos];
    let where = `${citarIdentificador(coluna)} = ANY($1)`;
    if (temEscopoEmpresa(r) && empresaId !== undefined) {
      params.push(empresaId);
      where += ` AND ${citarIdentificador('empresa_id')} = $${params.length}`;
    }
    const res = await q(
      `SELECT ${citarIdentificador(coluna)} AS alvo, COUNT(*)::int AS n
         FROM ${citarIdentificador(r.table)}
        WHERE ${where}
        GROUP BY ${citarIdentificador(coluna)}`,
      params,
      tx
    );
    for (const row of res.rows as { alvo: unknown; n: number }[]) {
      const id = Number(row.alvo);
      if (Number.isInteger(id)) out.set(id, Number(row.n));
    }
    return out;
  }

  /**
   * SOMATÓRIA AGREGADA — GROUP BY em UMA consulta para a página inteira.
   *
   * Serve ao SALDO de estoque de insumos: o saldo vive na tabela
   * `estoque_insumos` (um saldo por insumo), não na linha de `insumos`. Sem
   * esta agregação, a listagem teria de chamar o saldo linha a linha — o N+1
   * que a listagem do ERP precisa evitar. Mesmas garantias de
   * `countByColumn`: nomes de tabela/coluna vêm do METADADO (nunca do input do
   * usuário) e passam por `identificadorSeguro`; os ids entram como parâmetro;
   * o recorte de empresa é obrigatório quando o recurso é tenantado.
   */
  async sumByColumn(
    r: Resource,
    grupo: string,
    valor: string,
    ids: number[],
    empresaId?: number,
    tx?: Tx
  ): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const alvos = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
    if (!alvos.length) return out;
    const colunasReais = new Set(columnsOf(r).map((f) => f.name));
    if (!colunasReais.has(grupo) || !colunasReais.has(valor)) return out;
    if (!identificadorSeguro(grupo) || !identificadorSeguro(valor) || !identificadorSeguro(r.table)) return out;
    const params: unknown[] = [alvos];
    let where = `${citarIdentificador(grupo)} = ANY($1)`;
    if (temEscopoEmpresa(r) && empresaId !== undefined) {
      params.push(empresaId);
      where += ` AND ${citarIdentificador('empresa_id')} = $${params.length}`;
    }
    const res = await q(
      `SELECT ${citarIdentificador(grupo)} AS alvo,
              COALESCE(SUM(${citarIdentificador(valor)}), 0) AS total
         FROM ${citarIdentificador(r.table)}
        WHERE ${where}
        GROUP BY ${citarIdentificador(grupo)}`,
      params,
      tx
    );
    for (const row of res.rows as { alvo: unknown; total: unknown }[]) {
      const id = Number(row.alvo);
      const n = Number(row.total);
      if (Number.isInteger(id) && Number.isFinite(n)) out.set(id, n);
    }
    return out;
  }

  /**
   * ÚLTIMA LINHA POR GRUPO — DISTINCT ON em UMA consulta para a página inteira.
   *
   * Serve à coluna derivada "Última movimentação" da ficha do insumo: a
   * movimentação mais recente vive em `movimentacoes_insumos`, não na linha de
   * `insumos`. Sem esta agregação, a ficha teria de buscar a última movimentação
   * insumo a insumo — o N+1 que a ficha do ERP precisa evitar.
   *
   * Segurança: tabela/colunas vêm do METADADO (nunca do input do usuário) e
   * passam por `identificadorSeguro`; os ids entram como parâmetro; o recorte de
   * empresa é obrigatório quando o recurso é tenantado; as chaves de `filtro`
   * também são validadas contra as colunas reais e os valores entram como
   * parâmetros.
   */
  async ultimosPorColuna(
    r: Resource,
    grupo: string,
    ordenarPor: string,
    ids: number[],
    empresaId?: number,
    filtro?: Record<string, unknown>,
    tx?: Tx
  ): Promise<Map<number, Row>> {
    const out = new Map<number, Row>();
    const alvos = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
    if (!alvos.length) return out;
    const colunasReais = new Set(columnsOf(r).map((f) => f.name));
    // `id` é coluna universal (não é campo do recurso): aceito como ordenação
    // para o caso de "a linha mais recente por id" (ex.: o saldo único do insumo).
    if (!colunasReais.has(grupo) || !(ordenarPor === 'id' || colunasReais.has(ordenarPor))) return out;
    if (!identificadorSeguro(grupo) || !identificadorSeguro(ordenarPor) || !identificadorSeguro(r.table)) return out;
    const params: unknown[] = [alvos];
    let where = `${citarIdentificador(grupo)} = ANY($1)`;
    if (temEscopoEmpresa(r) && empresaId !== undefined) {
      params.push(empresaId);
      where += ` AND ${citarIdentificador('empresa_id')} = $${params.length}`;
    }
    for (const [coluna, valor] of Object.entries(filtro ?? {})) {
      if (!colunasReais.has(coluna) || !identificadorSeguro(coluna)) continue;
      params.push(valor);
      where += ` AND ${citarIdentificador(coluna)} = $${params.length}`;
    }
    const res = await q(
      `SELECT DISTINCT ON (${citarIdentificador(grupo)}) *
         FROM ${citarIdentificador(r.table)}
        WHERE ${where}
        ORDER BY ${citarIdentificador(grupo)}, ${citarIdentificador(ordenarPor)} DESC NULLS LAST, id DESC`,
      params,
      tx
    );
    for (const row of res.rows as Row[]) {
      const id = Number(row[grupo]);
      if (Number.isInteger(id)) out.set(id, row);
    }
    return out;
  }

  async saveOAuthConsent(usuarioId: number, clientId: string, empresaId: number, scope: string): Promise<Row> {
    // O alvo reproduz uq_oauth_consents_ativo. A arbitragem do índice consulta
    // e bloqueia o ativo mesmo entre processos; não há SELECT/INSERT racy.
    const res = await q(`
      INSERT INTO oauth_consents (usuario_id, client_id, empresa_id, scope)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (usuario_id, client_id, empresa_id) WHERE revoked_at IS NULL
      DO UPDATE SET scope = EXCLUDED.scope
      RETURNING *`, [usuarioId, clientId, empresaId, scope]);
    if (!res.rows[0]) throw new Error('Consentimento OAuth sem retorno');
    return res.rows[0];
  }

  async insert(r: Resource, data: Payload, tx?: Tx): Promise<Row> {
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    const keys = Object.keys(data).filter((k) => allowed.has(k));
    const hasCriado = r.fields.some((f) => f.name === 'criado_em');
    const cols = keys.slice();
    const vals = keys.map((_, i) => `$${i + 1}`);
    if (hasCriado && !keys.includes('criado_em')) {
      cols.push('criado_em');
      vals.push('now()');
    }
    const campos = camposPorNome(r);
    const valores = keys.map((k) => parametroJson(campos.get(k), data[k]));
    const held = cols.length ? leaseHeldSql(valores.length + 1) : null;
    if (!cols.length && currentCronLease()) await assertCurrentLeaseAlive();
    const sql = held
      ? `INSERT INTO ${r.table} (${cols.join(', ')}) SELECT ${vals.join(', ')} WHERE ${held.sql} RETURNING *`
      : cols.length
        ? `INSERT INTO ${r.table} (${cols.join(', ')}) VALUES (${vals.join(', ')}) RETURNING *`
        : `INSERT INTO ${r.table} DEFAULT VALUES RETURNING *`;
    const res = await q(sql, held ? [...valores, ...held.params] : valores, tx);
    if (!res.rows[0]) {
      if (currentCronLease()) throw new CronLeaseLostError();
      throw new Error('INSERT sem retorno');
    }
    return res.rows[0];
  }

  async update(r: Resource, id: number, data: Payload, tx?: Tx): Promise<Row | null> {
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    // criado_em/atualizado_em são geridos pelo store: payloads que espelham a
    // linha inteira (padrão patch-then-save) não podem atribuí-los de novo —
    // "multiple assignments to same column" (42601).
    const keys = Object.keys(data).filter((k) => allowed.has(k) && k !== 'id' && k !== 'atualizado_em' && k !== 'criado_em');
    const sets = keys.map((k, i) => `${k} = $${i + 2}`);
    if (r.fields.some((f) => f.name === 'atualizado_em')) sets.push('atualizado_em = now()');
    if (!sets.length) return this.get(r, id, tx);
    const campos = camposPorNome(r);
    const params = [id, ...keys.map((k) => parametroJson(campos.get(k), data[k]))];
    const fenced = comFencing(`UPDATE ${r.table} SET ${sets.join(', ')} WHERE id = $1`, params);
    const res = await q(`${fenced.sql} RETURNING *`, fenced.params, tx);
    return recusarSeLeasePerdido(res.rows[0] ?? null, !res.rows[0]);
  }

  async remove(r: Resource, id: number, tx?: Tx): Promise<boolean> {
    const fenced = comFencing(`DELETE FROM ${r.table} WHERE id = $1`, [id]);
    const res = await q(fenced.sql, fenced.params, tx);
    const ok = (res.rowCount ?? 0) > 0;
    await recusarSeLeasePerdido(ok, !ok);
    return ok;
  }

  async adjustStock(
    produtoId: number,
    tamanhoId: number | null,
    local: string,
    delta: number,
    tx?: Tx,
    localId?: number | null,
    empresaId?: number
  ): Promise<Row> {
    const cell = await canonicalStockCell(produtoId, tamanhoId, local, localId, empresaId, tx);
    const alvoConflito = tamanhoId === null
      ? '(empresa_id, produto_id, local_id) WHERE tamanho_id IS NULL AND local_id IS NOT NULL'
      : '(empresa_id, produto_id, tamanho_id, local_id) WHERE tamanho_id IS NOT NULL AND local_id IS NOT NULL';
    const res = await q(
      `INSERT INTO estoques (empresa_id, produto_id, tamanho_id, local, local_id, quantidade, criado_em)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT ${alvoConflito}
       DO UPDATE SET
         quantidade = estoques.quantidade + EXCLUDED.quantidade,
         local_id = EXCLUDED.local_id,
         atualizado_em = now()
       RETURNING *`,
      [cell.empresaId, produtoId, tamanhoId, cell.local, cell.localId, delta],
      tx
    );
    return res.rows[0];
  }

  /**
   * DIAGNÓSTICO DE DEPENDÊNCIAS (PostgreSQL).
   *
   * As relações de entrada NÃO são uma lista fixa: saem do catálogo
   * (pg_constraint), então toda FK real — inclusive as criadas por migrations
   * futuras — aparece. A ação referencial decide se o banco recusa o DELETE
   * (NO ACTION/RESTRICT) ou se apenas acompanha (CASCADE/SET NULL).
   *
   * SEGURANÇA:
   *   • tabela/colunas vêm do catálogo, nunca do input do usuário, e ainda
   *     passam por `identificadorSeguro` + `citarIdentificador` antes do SQL;
   *   • todo valor entra como parâmetro ($1, $2...);
   *   • toda contagem é recortada por `empresa_id` quando a tabela dependente
   *     tem essa coluna — uma empresa nunca vê vínculo de outra;
   *   • a operação é somente leitura (nenhum DELETE/UPDATE/INSERT).
   */
  async dependenciasDe(r: Resource, id: number, empresaId: number, tx?: Tx): Promise<RelacaoDependente[]> {
    const out: RelacaoDependente[] = [];
    const alvo = await q('SELECT c.oid::int AS oid FROM pg_class c WHERE c.oid = to_regclass($1)', [r.table], tx);
    const oid = Number(alvo.rows[0]?.oid ?? 0);

    if (oid > 0) {
      const fks = await q(
        `SELECT src.relname AS tabela,
                con.confdeltype AS acao,
                ARRAY(
                  SELECT a.attname::text
                    FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                   ORDER BY k.ord
                ) AS colunas,
                ARRAY(
                  SELECT a.attname::text
                    FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                   ORDER BY k.ord
                ) AS alvo_colunas
           FROM pg_constraint con
           JOIN pg_class src ON src.oid = con.conrelid
          WHERE con.contype = 'f' AND con.confrelid = $1::oid
          ORDER BY src.relname, con.conname`,
        [oid],
        tx
      );

      // Agrupa por tabela dependente: várias constraints para a mesma tabela
      // (ex.: devolucoes simples + composta) não podem contar em dobro.
      const grupos = new Map<string, { colsets: string[][]; alvoColsets: string[][]; acao: AcaoReferencial }>();
      for (const row of fks.rows) {
        const tabela = String(row.tabela);
        const grupo = grupos.get(tabela) ?? { colsets: [], alvoColsets: [], acao: 'LOGICO' as AcaoReferencial };
        grupo.colsets.push((row.colunas as string[]).map(String));
        grupo.alvoColsets.push((row.alvo_colunas as string[]).map(String));
        const acao = acaoDeCodigo(String(row.acao));
        grupo.acao = grupo.colsets.length === 1 ? acao : acaoMaisForte(grupo.acao, acao);
        grupos.set(tabela, grupo);
      }

      for (const [tabela, grupo] of grupos) {
        if (!identificadorSeguro(tabela)) continue;
        const meta = await q(
          `SELECT a.attname::text AS attname
             FROM pg_attribute a
            WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attname IN ('id', 'empresa_id')`,
          [tabela],
          tx
        );
        const colunasTabela = new Set(meta.rows.map((x) => String(x.attname)));
        if (!colunasTabela.has('id')) continue;

        const params: unknown[] = [];
        const predicados: string[] = [];
        for (let i = 0; i < grupo.colsets.length; i++) {
          const mapa = mapaDeValores(grupo.colsets[i], grupo.alvoColsets[i], id, empresaId);
          if (!mapa) continue;
          const partes: string[] = [];
          let invalido = false;
          for (const [coluna, valor] of Object.entries(mapa)) {
            if (!identificadorSeguro(coluna)) {
              invalido = true;
              break;
            }
            params.push(valor);
            partes.push(`${citarIdentificador(coluna)} = $${params.length}`);
          }
          if (invalido || !partes.length) continue;
          // Defesa em profundidade: mesmo que a FK simples não traga a empresa,
          // o dependente é recortado pela empresa do registro-alvo. Vale só
          // para recursos escopados — em `empresas` a coluna `empresa_id` é a
          // própria FK para o alvo, não um filtro de tenant.
          if (r.empresa === true && colunasTabela.has('empresa_id') && !('empresa_id' in mapa)) {
            params.push(empresaId);
            partes.push(`${citarIdentificador('empresa_id')} = $${params.length}`);
          }
          predicados.push(`(${partes.join(' AND ')})`);
        }
        if (!predicados.length) continue;

        const where = predicados.join(' OR ');
        const limite = LIMITE_IDS_POR_VINCULO + 1;
        const res = await q(
          `SELECT count(*)::int AS total,
                  (SELECT array_agg(x.id ORDER BY x.id)
                     FROM (SELECT id FROM ${citarIdentificador(tabela)} WHERE ${where} ORDER BY id LIMIT ${limite}) x) AS ids
             FROM ${citarIdentificador(tabela)}
            WHERE ${where}`,
          params,
          tx
        );
        const ids = ((res.rows[0]?.ids as Array<number | string> | null) ?? [])
          .map((x) => Number(x))
          .filter((n) => Number.isFinite(n));
        out.push({
          tabela,
          colunas: grupo.colsets.length === 1 ? grupo.colsets[0] : [...new Set(grupo.colsets.flat())],
          quantidade: Number(res.rows[0]?.total ?? 0),
          ids: ids.slice(0, LIMITE_IDS_POR_VINCULO),
          idsTruncados: ids.length > LIMITE_IDS_POR_VINCULO,
          acao: grupo.acao,
          fk: true,
        });
      }
    }

    // Vínculos LÓGICOS (sem FK): referências por coluna textual gravadas pelos
    // módulos. Mesma classificação do MemStore — nada de SQL por input.
    for (const logico of VINCULOS_LOGICOS) {
      const chave = logico.chave(r, id);
      if (!chave) continue;
      if (!identificadorSeguro(logico.tabela)) continue;
      const params: unknown[] = [];
      const partes: string[] = [];
      let invalido = false;
      for (const [coluna, valor] of Object.entries(chave)) {
        if (!identificadorSeguro(coluna)) {
          invalido = true;
          break;
        }
        if (Array.isArray(valor)) {
          params.push(valor.map(String));
          partes.push(`${citarIdentificador(coluna)} = ANY($${params.length}::text[])`);
        } else {
          params.push(valor);
          partes.push(`${citarIdentificador(coluna)} = $${params.length}`);
        }
      }
      if (invalido || !partes.length) continue;
      if (logico.escopoEmpresa) {
        const meta = await q(
          `SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attname = 'empresa_id' AND a.attnum > 0 AND NOT a.attisdropped`,
          [logico.tabela],
          tx
        );
        if (!meta.rows.length) continue;
        params.push(empresaId);
        partes.push(`${citarIdentificador('empresa_id')} = $${params.length}`);
      }
      const where = partes.join(' AND ');
      const limite = LIMITE_IDS_POR_VINCULO + 1;
      const res = await q(
        `SELECT count(*)::int AS total,
                (SELECT array_agg(x.id ORDER BY x.id)
                   FROM (SELECT id FROM ${citarIdentificador(logico.tabela)} WHERE ${where} ORDER BY id LIMIT ${limite}) x) AS ids
           FROM ${citarIdentificador(logico.tabela)}
          WHERE ${where}`,
        params,
        tx
      );
      const ids = ((res.rows[0]?.ids as Array<number | string> | null) ?? [])
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n));
      out.push({
        tabela: logico.tabela,
        colunas: Object.keys(chave),
        quantidade: Number(res.rows[0]?.total ?? 0),
        ids: ids.slice(0, LIMITE_IDS_POR_VINCULO),
        idsTruncados: ids.length > LIMITE_IDS_POR_VINCULO,
        acao: 'LOGICO',
        fk: false,
      });
    }

    return out;
  }

  async tryUpdateIf(r: Resource, id: number, esperado: Payload, data: Payload, tx?: Tx): Promise<Row | null> {
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    const params: unknown[] = [id];
    const conds: string[] = [`id = $1`];
    for (const [k, v] of Object.entries(esperado)) {
      if (!allowed.has(k)) continue;
      if (v === null || v === undefined) conds.push(`${k} IS NULL`);
      else {
        params.push(v);
        conds.push(`${k} = $${params.length}`);
      }
    }
    const keys = Object.keys(data).filter((k) => allowed.has(k) && k !== 'id' && k !== 'atualizado_em' && k !== 'criado_em');
    const sets = keys.map((k, i) => `${k} = $${params.length + 1 + i}`);
    if (r.fields.some((f) => f.name === 'atualizado_em')) sets.push('atualizado_em = now()');
    if (!sets.length) return this.get(r, id, tx);
    const allParams = [...params, ...keys.map((k) => data[k])];
    const fenced = comFencing(`UPDATE ${r.table} SET ${sets.join(', ')} WHERE ${conds.join(' AND ')}`, allParams);
    const res = await q(`${fenced.sql} RETURNING *`, fenced.params, tx);
    return recusarSeLeasePerdido(res.rows[0] ?? null, !res.rows[0]);
  }

  async tryAdjustStock(
    produtoId: number,
    tamanhoId: number | null,
    local: string,
    delta: number,
    tx?: Tx,
    minimo = 0,
    localId?: number | null,
    empresaId?: number
  ): Promise<Row | null> {
    const cell = await canonicalStockCell(produtoId, tamanhoId, local, localId, empresaId, tx);
    // Os índices parciais separam tamanho presente de NULL, e incluem a empresa
    // e o local textual derivado do ID canônico. O UPDATE toma row lock: saídas
    // concorrentes nunca passam ambas pelo mesmo saldo.
    const alvoConflito = tamanhoId === null
      ? '(empresa_id, produto_id, local_id) WHERE tamanho_id IS NULL AND local_id IS NOT NULL'
      : '(empresa_id, produto_id, tamanho_id, local_id) WHERE tamanho_id IS NOT NULL AND local_id IS NOT NULL';
    await q(
      `INSERT INTO estoques (empresa_id, produto_id, tamanho_id, local, local_id, quantidade, criado_em)
       VALUES ($1, $2, $3, $4, $5, 0, now())
       ON CONFLICT ${alvoConflito} DO NOTHING`,
      [cell.empresaId, produtoId, tamanhoId, cell.local, cell.localId],
      tx
    );
    if (delta === 0) {
      const atual = await q(
        `SELECT * FROM estoques
          WHERE empresa_id = $1 AND produto_id = $2
            AND tamanho_id IS NOT DISTINCT FROM $3 AND local = $4 AND local_id = $5
          LIMIT 1`,
        [cell.empresaId, produtoId, tamanhoId, cell.local, cell.localId],
        tx
      );
      return atual.rows[0] ?? null;
    }
    const res = await q(
      `UPDATE estoques
          SET quantidade = quantidade + $4,
              local_id = $6,
              atualizado_em = now()
        WHERE empresa_id = $1 AND produto_id = $2
          AND tamanho_id IS NOT DISTINCT FROM $7 AND local = $3
          AND local_id = $6
          AND quantidade + $4 >= $5
        RETURNING *`,
      [cell.empresaId, produtoId, cell.local, delta, minimo, cell.localId, tamanhoId],
      tx
    );
    if (!res.rows[0] && cell.localId !== null) {
      const mismatch = await q(
        `SELECT 1 FROM estoques WHERE empresa_id = $1 AND produto_id = $2
           AND tamanho_id IS NOT DISTINCT FROM $3
           AND (local_id = $5 OR (local_id IS NULL AND local = $4))
           AND (local_id IS DISTINCT FROM $5 OR local IS DISTINCT FROM $4) LIMIT 1`,
        [cell.empresaId, produtoId, tamanhoId, cell.local, cell.localId],
        tx
      );
      if (mismatch.rows.length) throw new HttpError(409, 'O saldo possui vínculo de local inconsistente.');
    }
    return res.rows[0] ?? null;
  }

  async insertMany(r: Resource, rows: Payload[], tx?: Tx): Promise<Row[]> {
    if (!rows.length) return [];
    const allowed = new Set(columnsOf(r).map((f) => f.name).concat(COLUNAS_AUTENTICACAO));
    const cols = Array.from(new Set(rows.flatMap((d) => Object.keys(d).filter((k) => allowed.has(k)))));
    if (!cols.length) return rows.map(() => ({} as Row));
    const hasCriado = r.fields.some((f) => f.name === 'criado_em') && !cols.includes('criado_em');
    const all = hasCriado ? [...cols, 'criado_em'] : cols;
    const params: unknown[] = [];
    const campos = camposPorNome(r);
    const tuples = rows.map((d) => {
      const vals = cols.map((c) => {
        params.push(parametroJson(campos.get(c), d[c] ?? null));
        return `$${params.length}`;
      });
      if (hasCriado) vals.push('now()');
      return `(${vals.join(', ')})`;
    });
    const res = await q(`INSERT INTO ${r.table} (${all.join(', ')}) VALUES ${tuples.join(', ')} RETURNING *`, params, tx);
    return res.rows as Row[];
  }

  async adjustInsumoStock(insumoId: number, delta: number, tx?: Tx, empresaId?: number): Promise<Row> {
    const dono = await canonicalInsumoEmpresa(insumoId, empresaId, tx);
    const res = await q(
      `INSERT INTO estoque_insumos (empresa_id, insumo_id, quantidade, atualizado_em)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (insumo_id)
       DO UPDATE SET quantidade = ROUND((estoque_insumos.quantidade + EXCLUDED.quantidade)::numeric, 3), atualizado_em = now()
       WHERE estoque_insumos.empresa_id = EXCLUDED.empresa_id
       RETURNING *`,
      [dono, insumoId, delta],
      tx
    );
    if (!res.rows[0]) throw new HttpError(409, 'O saldo do insumo possui vínculo de empresa inconsistente. Nenhuma alteração foi aplicada.');
    return res.rows[0];
  }

  async insumoStock(insumoId: number, tx?: Tx, empresaId?: number): Promise<number> {
    const dono = await canonicalInsumoEmpresa(insumoId, empresaId, tx);
    const res = await q('SELECT empresa_id, quantidade FROM estoque_insumos WHERE insumo_id = $1', [insumoId], tx);
    if (!res.rows[0]) return 0;
    if (Number(res.rows[0].empresa_id ?? EMPRESA_PADRAO) !== dono) {
      throw new HttpError(409, 'O saldo do insumo possui vínculo de empresa inconsistente. Nenhuma leitura foi aplicada.');
    }
    return Number(res.rows[0].quantidade ?? 0);
  }

  async audit(entry: AuditEntry, tx?: Tx): Promise<void> {
    // P2-01: normaliza o payload para o formato persistido (Date → ISO UTC com
    // ms) ANTES de assinar. Sem isto, a assinatura era calculada sobre o objeto
    // cru (Date canônico = "{}") enquanto o JSONB gravava a string ISO — a
    // cadeia quebrava na releitura.
    const dadosBrutos = entry.dados;
    const dados = dadosBrutos === undefined ? undefined : normalizarPayloadAuditoria(dadosBrutos);
    const empresaId = entry.empresa_id ?? EMPRESA_PADRAO;
    // Gera o instante antes da assinatura e persiste exatamente o mesmo valor.
    const data = new Date().toISOString();
    const assinavel = { ...entry, dados, empresa_id: empresaId, data, hash_versao: 2 };
    // Cadeia de hashes: preciso do hash do último evento; com lock para não
    // bifurcar a cadeia quando dois eventos são gravados ao mesmo tempo.
    const escrever = async (t: Tx) => {
      await q(`SELECT pg_advisory_xact_lock(hashtext('brobond-auditoria'))`, [], t);
      const prev = await q(`SELECT hash FROM auditoria WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1`, [], t);
      const hash_anterior = prev.rows[0]?.hash ? String(prev.rows[0].hash) : '';
      const hash = hashCadeiaAuditoria(hash_anterior, assinavel);
      await q(
        `INSERT INTO auditoria (usuario_id, usuario, acao, recurso, registro_id, descricao, dados, hash_anterior, hash, empresa_id, data, hash_versao)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 2)`,
        [
          entry.usuario_id,
          entry.usuario,
          entry.acao,
          entry.recurso,
          entry.registro_id,
          entry.descricao,
          dados === undefined ? null : JSON.stringify(dados),
          hash_anterior,
          hash,
          empresaId,
          data,
        ],
        t
      );
    };
    if (tx) await escrever(tx);
    // Esperar a trava deve preceder um snapshot novo; SERIALIZABLE fixaria
    // um snapshot anterior ao commit do escritor e poderia abortar a auditoria
    // depois de o efeito de negócio já ter sido confirmado.
    else await withTransaction((client) => escrever(client), 'read committed');
  }

  async verificarAuditoria(): Promise<AuditoriaVerificacao> {
    // Freeze the upper ID and scan the entire chain in bounded pages. The old
    // LIMIT 100000 could report OK while never checking newer audit entries.
    const limite = Number((await q(`SELECT COALESCE(MAX(id), 0) AS ultimo FROM auditoria`)).rows[0].ultimo);
    const resultado: AuditoriaVerificacao = { ok: true, total: 0, verificadas: 0, quebras: [] };
    let cursor = 0;
    let anterior = '';
    while (cursor < limite) {
      const pagina = await q(`SELECT * FROM auditoria WHERE id > $1 AND id <= $2 ORDER BY id ASC LIMIT 5000`, [cursor, limite]);
      if (!pagina.rows.length) break;
      const trecho = verificarCadeiaAuditoria(pagina.rows, anterior);
      resultado.total += trecho.total;
      resultado.verificadas += trecho.verificadas;
      resultado.quebras.push(...trecho.quebras);
      if (!trecho.ok) resultado.ok = false;
      for (const row of pagina.rows) if (row.hash) anterior = String(row.hash);
      cursor = Number(pagina.rows[pagina.rows.length - 1].id);
    }
    return resultado;
  }

  /**
   * Painel "Meu negócio": agregados sobre as tabelas com `empresa_id`.
   *
   * MULTIEMPRESA: com `escopo` de uma empresa (padrão), cada consulta recebe
   * `empresa_id = $1`; sem recorte (escopo consolidado autorizado ou chamada de
   * sistema sem escopo) mantém a leitura do grupo inteiro.
   */
  async dashboard(escopo?: EscopoEmpresa | null): Promise<DashboardData> {
    const emp = escopo && !escopo.consolidado ? escopo.empresaId : null;
    const p: unknown[] = emp === null ? [] : [emp];
    // Condição de empresa por alias de tabela ('' quando não há recorte).
    const w = (alias: string) => (emp === null ? '' : ` AND ${alias}.empresa_id = $1`);
    const [kpis, alertas, ordens, recentes, chart6, chart7, chart8, chart9, saldos] = await Promise.all([
      query(`
        SELECT
          COALESCE((SELECT SUM(e.quantidade * COALESCE(p.custo, 0)) FROM estoques e JOIN produtos p ON p.id = e.produto_id WHERE TRUE${w('e')}), 0)::float AS valor_estoque,
          COALESCE((SELECT SUM(quantidade) FROM estoques WHERE TRUE${w('estoques')}), 0)::int AS pecas_estoque,
          (SELECT COUNT(*) FROM estoques WHERE estoque_min > 0 AND quantidade <= estoque_min${w('estoques')})::int AS itens_alerta,
          (SELECT COUNT(*) FROM ordens_fabricacao WHERE status IN ('planejada', 'em_producao')${w('ordens_fabricacao')})::int AS producao,
          (SELECT COUNT(*) FROM vendas WHERE status = 'aberta'${w('vendas')})::int AS vendas_abertas,
          (SELECT COUNT(*) FROM compras WHERE status = 'pendente'${w('compras')})::int AS compras_pendentes,
          (SELECT COALESCE(SUM(total), 0) FROM vendas WHERE status IN ('faturada', 'entregue') AND faturada_em >= timezone('America/Sao_Paulo', date_trunc('month', ${sqlCivil('now()')}))${w('vendas')})::float AS vendas_mes,
          (SELECT COALESCE(SUM(comissao_valor), 0) FROM vendas WHERE status IN ('faturada', 'entregue')${w('vendas')})::float AS comissoes_pagar,
          (SELECT COUNT(*) FROM produtos WHERE TRUE${w('produtos')})::int AS produtos,
          (SELECT COUNT(*) FROM clientes WHERE TRUE${w('clientes')})::int AS clientes,
          (SELECT COUNT(*) FROM fornecedores WHERE TRUE${w('fornecedores')})::int AS fornecedores,
          (SELECT COUNT(*) FROM insumos WHERE TRUE${w('insumos')})::int AS insumos
      `, p),
      query(`
        SELECT concat_ws(' — ', p.sku, p.nome) AS produto, t.codigo AS tamanho, e.local, e.quantidade, e.estoque_min
        FROM estoques e
        JOIN produtos p ON p.id = e.produto_id
        LEFT JOIN tamanhos t ON t.id = e.tamanho_id
        WHERE e.estoque_min > 0 AND e.quantidade <= e.estoque_min${w('e')}
        ORDER BY (e.quantidade - e.estoque_min) ASC
        LIMIT 8
      `, p),
      query(`
        SELECT o.id, concat_ws(' — ', p.sku, p.nome) AS produto, t.codigo AS tamanho, o.quantidade, o.status, o.previsao
        FROM ordens_fabricacao o
        LEFT JOIN produtos p ON p.id = o.produto_id
        LEFT JOIN tamanhos t ON t.id = o.tamanho_id
        WHERE o.status IN ('planejada', 'em_producao')${w('o')}
        ORDER BY o.previsao ASC NULLS LAST, o.id DESC
        LIMIT 8
      `, p),
      query(`
        SELECT data, usuario, acao, recurso, descricao
        FROM auditoria
        WHERE acao <> 'login'${w('auditoria')}
        ORDER BY data DESC
        LIMIT 8
      `, p),
      // Fase 5 — vendas por mês (12 meses, completando os meses sem venda).
      // MÊS CIVIL em America/Sao_Paulo: cada instante é agrupado no calendário brasileiro.
      query(`
        SELECT to_char(gs.mes, 'YYYY-MM') AS mes, COALESCE(SUM(v.total), 0)::float AS total
        FROM generate_series(date_trunc('month', ${sqlCivil('now()')}) - interval '11 months', date_trunc('month', ${sqlCivil('now()')}), interval '1 month') AS gs(mes)
        LEFT JOIN vendas v ON v.status IN ('faturada', 'entregue') AND date_trunc('month', ${sqlCivil('COALESCE(v.faturada_em, v.data)')}) = gs.mes${w('v')}
        GROUP BY gs.mes ORDER BY gs.mes ASC
      `, p),
      // Fase 5 — produção concluída por semana (8 semanas; OP por grade soma a grade).
      // SEMANA CIVIL em America/Sao_Paulo (segunda a domingo, horário de Brasília).
      query(`
        SELECT to_char(gs.sem, 'YYYY-MM-DD') AS semana,
               COALESCE(SUM(CASE
                 WHEN o.tipo = 'grade' THEN (SELECT COALESCE(SUM(io.quantidade), 0) FROM itens_ordem io WHERE io.ordem_id = o.id)
                 ELSE o.quantidade END), 0)::int AS pecas,
               COUNT(o.id)::int AS ordens
        FROM generate_series(date_trunc('week', ${sqlCivil('now()')}) - interval '7 weeks', date_trunc('week', ${sqlCivil('now()')}), interval '1 week') AS gs(sem)
        LEFT JOIN ordens_fabricacao o
          ON o.status = 'concluida' AND date_trunc('week', ${sqlCivil('COALESCE(o.concluida_em, o.atualizado_em, o.criado_em)')}) = gs.sem${w('o')}
        GROUP BY gs.sem ORDER BY gs.sem ASC
      `, p),
      // Fase 5 — top 10 produtos por faturamento (pedidos faturados/entregues)
      query(`
        SELECT concat_ws(' — ', p.sku, p.nome) AS produto, SUM(iv.subtotal)::float AS total
        FROM itens_venda iv
        JOIN vendas v ON v.id = iv.venda_id AND v.status IN ('faturada', 'entregue')${w('v')}
        JOIN produtos p ON p.id = iv.produto_id
        GROUP BY p.id, p.sku, p.nome
        ORDER BY total DESC
        LIMIT 10
      `, p),
      // Fase 3 — insumos abaixo do estoque mínimo
      query(`
        SELECT i.nome AS insumo, ei.quantidade, ei.estoque_min
        FROM estoque_insumos ei
        JOIN insumos i ON i.id = ei.insumo_id
        WHERE ei.estoque_min > 0 AND ei.quantidade <= ei.estoque_min${w('ei')}
        ORDER BY (ei.quantidade - ei.estoque_min) ASC
        LIMIT 8
      `, p),
      // Valorização em três bases (custo × atacado × varejo) — saldo por produto,
      // somando todos os tamanhos e locais; o cálculo fica em valorizacao.ts.
      query(`
        SELECT p.id, concat_ws(' — ', p.sku, p.nome) AS produto, c.nome AS colecao,
               SUM(e.quantidade)::int AS pecas,
               COALESCE(p.custo, 0)::float AS custo,
               COALESCE(p.preco_venda, 0)::float AS preco_venda,
               COALESCE(p.preco_atacado, 0)::float AS preco_atacado
        FROM estoques e
        JOIN produtos p ON p.id = e.produto_id
        LEFT JOIN colecoes c ON c.id = p.colecao_id
        WHERE TRUE${w('e')}
        GROUP BY p.id, p.sku, p.nome, c.nome, p.custo, p.preco_venda, p.preco_atacado
        HAVING SUM(e.quantidade) > 0
      `, p),
    ]);
    const k = kpis.rows[0] || {};
    return {
      valorEstoque: Number(k.valor_estoque || 0),
      pecasEstoque: Number(k.pecas_estoque || 0),
      valorizacao: valorizarEstoque(
        saldos.rows.map((r) => ({
          id: Number(r.id),
          produto: String(r.produto),
          colecao: r.colecao ? String(r.colecao) : null,
          pecas: Number(r.pecas || 0),
          custo: r.custo,
          preco_venda: r.preco_venda,
          preco_atacado: r.preco_atacado,
        }))
      ),
      itensAlerta: Number(k.itens_alerta || 0),
      producao: Number(k.producao || 0),
      vendasAbertas: Number(k.vendas_abertas || 0),
      comprasPendentes: Number(k.compras_pendentes || 0),
      vendasMes: Number(k.vendas_mes || 0),
      comissoesPagar: Number(k.comissoes_pagar || 0),
      totais: {
        produtos: Number(k.produtos || 0),
        clientes: Number(k.clientes || 0),
        fornecedores: Number(k.fornecedores || 0),
        insumos: Number(k.insumos || 0),
      },
      alertas: alertas.rows,
      ordens: ordens.rows,
      recentes: recentes.rows,
      vendasPorMes: chart6.rows.map((r: any) => ({ mes: String(r.mes), total: Number(r.total || 0) })),
      producaoPorSemana: chart7.rows.map((r: any) => ({ semana: String(r.semana), pecas: Number(r.pecas || 0), ordens: Number(r.ordens || 0) })),
      topProdutos: chart8.rows.map((r: any) => ({ produto: String(r.produto), total: Number(r.total || 0) })),
      insumosAlerta: chart9.rows.map((r: any) => ({ insumo: String(r.insumo), quantidade: Number(r.quantidade || 0), estoque_min: Number(r.estoque_min || 0) })),
    };
  }

  async findUserByEmail(email: string): Promise<Row | null> {
    // SELECT * interno (nunca vai para o cliente): o login precisa do ciclo de
    // vida completo (bloqueio, expiração, tentativas) e das permissões/alçadas.
    const res = await query('SELECT * FROM usuarios WHERE LOWER(email) = LOWER($1) LIMIT 1', [email]);
    return res.rows[0] ?? null;
  }

  async listUsuariosRaw(): Promise<Row[]> {
    const res = await query('SELECT id, nome, email, senha_hash, perfil, ativo, trocar_senha, token_versao FROM usuarios ORDER BY id');
    return res.rows;
  }

  async getPreferences(userId: number): Promise<Record<string, unknown>> {
    const res = await query('SELECT preferencias FROM usuarios WHERE id = $1', [userId]);
    const raw = res.rows[0]?.preferencias;
    return raw && typeof raw === 'object' ? raw : {};
  }

  async setPreferences(userId: number, prefs: Record<string, unknown>): Promise<void> {
    await query('UPDATE usuarios SET preferencias = $1, atualizado_em = now() WHERE id = $2', [JSON.stringify(prefs), userId]);
  }

  async touchLogin(userId: number, ip?: string | null): Promise<void> {
    // Login com sucesso: registra acesso, IP e zera as falhas consecutivas.
    await query(
      'UPDATE usuarios SET ultimo_login = now(), ultimo_ip = COALESCE($2, ultimo_ip), tentativas_falhas = 0, ultimo_falha_em = NULL WHERE id = $1',
      [userId, ip ?? null]
    ).catch(() => undefined);
  }

  // ------------------------------------------------------------------
  // Sessões (invalidação por dispositivo)
  // ------------------------------------------------------------------
  async criarSessao(s: Omit<Sessao, 'criada_em' | 'revogada_em'>): Promise<Sessao> {
    const res = await q(
      `INSERT INTO sessoes (id, usuario_id, expira_em, ip, user_agent) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [s.id, s.usuario_id, s.expira_em, s.ip, s.user_agent]
    );
    return res.rows[0];
  }

  async getSessao(id: string): Promise<Sessao | null> {
    const res = await q(`SELECT * FROM sessoes WHERE id = $1 LIMIT 1`, [id]);
    return res.rows[0] ?? null;
  }

  async listSessoesAtivas(usuarioId: number): Promise<Sessao[]> {
    const res = await q(
      `SELECT * FROM sessoes WHERE usuario_id = $1 AND revogada_em IS NULL AND expira_em > now() ORDER BY criada_em DESC LIMIT 50`,
      [usuarioId]
    );
    return res.rows;
  }

  async revogarSessao(id: string): Promise<boolean> {
    const res = await q(`UPDATE sessoes SET revogada_em = now(), reauth_valid_until = NULL WHERE id = $1 AND revogada_em IS NULL`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async setSessionReauth(usuarioId: number, sid: string, validUntil: string): Promise<boolean> {
    const res = await q(
      `UPDATE sessoes SET reauth_valid_until = $3
       WHERE id = $1 AND usuario_id = $2 AND revogada_em IS NULL AND expira_em > now()
       RETURNING id`,
      [sid, usuarioId, validUntil]
    );
    return (res.rowCount ?? 0) === 1;
  }

  async hasSessionReauth(usuarioId: number, sid: string): Promise<boolean> {
    const res = await q(
      `SELECT 1 FROM sessoes
       WHERE id = $1 AND usuario_id = $2 AND revogada_em IS NULL
         AND expira_em > now() AND reauth_valid_until > now()
       LIMIT 1`,
      [sid, usuarioId]
    );
    return (res.rowCount ?? 0) === 1;
  }

  async consumeMfaBackupCode(usuarioId: number, hash: string): Promise<number | null> {
    return this.transaction(async (tx) => {
      if (!tx) throw new Error('Consumo de código MFA exige transação PostgreSQL.');
      const selected = await tx.query('SELECT mfa_backup_hashes FROM usuarios WHERE id = $1 FOR UPDATE', [usuarioId]);
      const raw = selected.rows[0]?.mfa_backup_hashes;
      if (!raw) return null;
      let registros: { hash: string; usado_em: string | null }[];
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!Array.isArray(parsed)) return null;
        registros = parsed
          .filter((item: any) => item && typeof item.hash === 'string')
          .map((item: any) => ({ hash: item.hash, usado_em: typeof item.usado_em === 'string' ? item.usado_em : null }));
      } catch {
        return null;
      }
      const alvo = registros.find((item) => item.hash === hash && !item.usado_em);
      if (!alvo) return null;
      alvo.usado_em = new Date().toISOString();
      await tx.query(
        'UPDATE usuarios SET mfa_backup_hashes = $1, atualizado_em = now() WHERE id = $2',
        [JSON.stringify(registros), usuarioId]
      );
      return registros.filter((item) => !item.usado_em).length;
    }, { isolation: 'read committed' });
  }

  async consumeMfaTotpStep(usuarioId: number, step: number): Promise<boolean> {
    if (!Number.isSafeInteger(step) || step < 0) return false;
    const res = await q(
      `UPDATE usuarios
       SET mfa_ultimo_passo = $2, atualizado_em = now()
       WHERE id = $1
         AND (mfa_ultimo_passo IS NULL OR mfa_ultimo_passo < $2)
       RETURNING id`,
      [usuarioId, step]
    );
    return (res.rowCount ?? 0) === 1;
  }

  async revogarSessoes(usuarioId: number, exceto?: string, tx?: Tx): Promise<number> {
    const res = await q(
      `UPDATE sessoes SET revogada_em = CASE WHEN $2::text IS NULL OR id <> $2 THEN now() ELSE revogada_em END, reauth_valid_until = NULL WHERE usuario_id = $1 AND revogada_em IS NULL`,
      [usuarioId, exceto ?? null],
      tx
    );
    return res.rowCount ?? 0;
  }

  async limparSessoesEncerradas(): Promise<void> {
    await query(`DELETE FROM sessoes WHERE expira_em < now() - interval '7 days' OR revogada_em < now() - interval '7 days'`).catch(() => undefined);
  }

  // ------------------------------------------------------------------
  // Rate limit persistente
  // ------------------------------------------------------------------
  async rateLimitEstado(chave: string, windowMs: number): Promise<RateState | null> {
    const res = await q(`SELECT count, primeira_em, bloqueado_ate FROM login_tentativas WHERE chave = $1`, [chave]);
    const row = res.rows[0];
    if (!row) return null;
    const agora = Date.now();
    const primeira = new Date(row.primeira_em).getTime();
    const bloqueado = row.bloqueado_ate ? new Date(row.bloqueado_ate).getTime() : 0;
    if (agora - primeira > windowMs && bloqueado < agora) {
      await q(`DELETE FROM login_tentativas WHERE chave = $1`, [chave]);
      return null;
    }
    return { count: Number(row.count || 0), primeira_em: String(row.primeira_em), bloqueado_ate: row.bloqueado_ate ? String(row.bloqueado_ate) : null };
  }

  async rateLimitHit(chave: string, windowMs: number, max: number): Promise<{ restantes: number; bloqueado_ate: string | null }> {
    const segundos = Math.ceil(windowMs / 1000);
    const up = await q(
      `INSERT INTO login_tentativas (chave, count, primeira_em)
       VALUES ($1, 1, now())
       ON CONFLICT (chave) DO UPDATE SET
         count = CASE WHEN login_tentativas.primeira_em < now() - make_interval(secs => $2) THEN 1 ELSE login_tentativas.count + 1 END,
         primeira_em = CASE WHEN login_tentativas.primeira_em < now() - make_interval(secs => $2) THEN now() ELSE login_tentativas.primeira_em END
       RETURNING count`,
      [chave, segundos]
    );
    const count = Number(up.rows[0]?.count || 0);
    if (count < max) return { restantes: max - count, bloqueado_ate: null };
    const blk = await q(
      `UPDATE login_tentativas SET bloqueado_ate = now() + make_interval(secs => $2) WHERE chave = $1 RETURNING bloqueado_ate`,
      [chave, segundos]
    );
    return { restantes: 0, bloqueado_ate: blk.rows[0]?.bloqueado_ate ? String(blk.rows[0].bloqueado_ate) : null };
  }

  async rateLimitReset(chave: string): Promise<void> {
    await q(`DELETE FROM login_tentativas WHERE chave = $1`, [chave]);
  }

  async limparRateLimitsAntigos(): Promise<void> {
    await query(`DELETE FROM login_tentativas WHERE COALESCE(bloqueado_ate, primeira_em) < now() - interval '24 hours'`).catch(() => undefined);
  }

  async filesFor(recurso: string, registroIds: number[], tx?: Tx): Promise<FileMeta[]> {
    if (!registroIds.length) return [];
    const res = await q(
      `SELECT ${FILE_META_COLS} FROM arquivos WHERE recurso = $1 AND registro_id = ANY($2::int[]) ORDER BY principal DESC, ordem ASC, id ASC`,
      [recurso, registroIds],
      tx
    );
    return res.rows as FileMeta[];
  }

  async fileById(id: number): Promise<Row | null> {
    const res = await query('SELECT * FROM arquivos WHERE id = $1', [id]);
    return res.rows[0] ?? null;
  }
}

export function isPgAvailable(): boolean {
  return !!pool && isDbConnected();
}
