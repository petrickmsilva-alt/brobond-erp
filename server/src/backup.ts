// ============================================================
// Fase 6 — Backup administrativo.
//
//   GET /api/admin/backup (admin) → SQL de todas as tabelas públicas de negócio,
//   exceto ledger de migrations, sessões/tokens temporários e configurações livres.
//   Segredos são omitidos/invalidados; bytes de fotos (dados/thumb) ficam fora.
//
// A retenção PITR da Neon varia por plano e configuração. No projeto de
// produção auditado em 2026-12-04, o valor observado foi 6 horas. Este download
// não substitui um pg_dump completo, criptografado e armazenado fora da Neon;
// a política operacional deve manter cópias externas diárias e testes de restore.
// ============================================================
import type { Request, Response } from 'express';
import { HttpError } from './errors';
import { getStore } from './services';
import { currentUser, type AuthUser } from './auth';
import { escopoDoAtor, type EscopoEmpresa } from './empresa';
import { RESOURCES, type Resource } from './resources';
import type { Row, Store, Tx } from './store';

/**
 * Backup SQL é uma exportação integral do grupo; XLSX é uma exportação paginada
 * das entidades CRUD e não substitui o SQL completo. Ambos exigem administrador,
 * identidade real (não emergência), permissão e visão consolidada ativada.
 *
 * Não basta ser admin de uma empresa: esse perfil é local ao tenant e não
 * autoriza exportar dados das demais empresas.
 */
export function exigirBackupGlobal(actor: AuthUser): EscopoEmpresa {
  if (!actor || Number(actor.id) <= 0 || actor.perfil !== 'admin') {
    throw new HttpError(403, 'Somente administradores autenticados podem gerar backup.');
  }
  const escopo = escopoDoAtor(actor);
  if (!escopo.consolidado) {
    throw new HttpError(403, 'Backup integral exige permissão de consolidação e ativação explícita da visão consolidada.');
  }
  return escopo;
}

/**
 * Tabelas que não devem ser restauradas como estado de execução/credencial.
 * O schema é recriado pelas migrations; sessões e códigos OAuth são invalidados;
 * configurações genéricas podem conter segredos em valores livres.
 */
const TABELAS_META_NAO_RESTAURAVEIS = new Set(['schema_migrations', '_prisma_migrations']);

export const TABELAS_EXCLUIDAS_BACKUP = new Set([
  ...TABELAS_META_NAO_RESTAURAVEIS,
  'configuracoes',
  'connector_oauth_states',
  'oauth_authorization_codes',
  'oauth_tokens',
  'sessoes',
]);

/** Colunas com bytes de imagem ou material de autenticação que não é exportado. */
const EXCLUIR_COLUNAS = new Set([
  'dados', 'thumb',
  'senha_hash', 'senha_historico', 'mfa_secret', 'mfa_backup_hashes', 'mfa_ultimo_passo',
  'convite_token_hash', 'convite_expira_em', 'reset_token_hash', 'reset_expira_em',
  'access_token', 'refresh_token', 'checkout_token', 'lease_token', 'lease_token_hash',
  'client_secret', 'secret_hash', 'state_hash', 'refresh_hash',
  'credenciais_cifradas', 'webhook_segredo_cifrado', 'segredo_cifrado',
  'provider_token_cifrado', 'certificado_senha_cifrada', 'csc_token_cifrado',
]);

const COLUNAS_INVALIDADAS = new Set(['token', 'token_hash', 'code_hash']);

function colunaSensivel(coluna: string): boolean {
  if (coluna === 'fencing_token' || coluna === 'token_versao' || coluna === 'token_prefix') return false;
  if (EXCLUIR_COLUNAS.has(coluna) || COLUNAS_INVALIDADAS.has(coluna)) return true;
  return /(?:senha|password|secret|credencia|cifrad|mfa_backup|(?:^|_)(?:access|refresh|checkout|lease|reset|convite)_?token(?:_hash)?$|(?:^|_)private_key$|(?:^|_)api_key$)/i.test(coluna);
}

/** Lista todas as tabelas públicas de negócio, não apenas recursos CRUD. */
export async function listarTabelasBackup(pool: any): Promise<string[]> {
  const { rows } = await pool.query(
    'SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename'
  );
  return rows
    .map((r: any) => String(r.tablename))
    .filter((t: string) => !TABELAS_EXCLUIDAS_BACKUP.has(t));
}

type CampoExportacaoXlsx = { name: string; label?: string; virtual?: boolean; type?: string };

/** Campos do XLSX seguem a mesma política de minimização do backup SQL. */
export function colunasSegurasParaXlsx(campos: CampoExportacaoXlsx[]): CampoExportacaoXlsx[] {
  return campos.filter((campo) =>
    !campo.virtual && campo.type !== 'images' && campo.type !== 'password' && !colunaSensivel(campo.name)
  );
}

/** Pagina toda a entidade em ordem estável; nunca limita a exportação aos primeiros 10.000 registros. */
export async function listarTodasAsLinhasParaXlsx(
  store: Pick<Store, 'list'>,
  resource: Resource,
  tx?: Tx
): Promise<Row[]> {
  const pageSize = 1_000;
  const linhas: Row[] = [];
  for (let page = 1; page <= 10_000; page++) {
    const resultado = await store.list(resource, { page, pageSize, sort: 'id', dir: 'asc' }, tx);
    linhas.push(...resultado.rows);
    if (!resultado.rows.length || linhas.length >= resultado.total) return linhas;
  }
  throw new HttpError(413, 'Exportação XLSX excede o limite seguro de paginação.');
}

async function colunasDaTabela(pool: any, tabela: string): Promise<string[]> {
  const res = await pool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema() ORDER BY ordinal_position`,
    [tabela]
  );
  return res.rows.map((r: any) => String(r.column_name));
}

/**
 * Gera o SQL de backup (o mesmo conteúdo servido por GET /api/admin/backup).
 * Extraído do handler para que o script de recuperação (`scripts/recovery-check.mjs`)
 * prove que o arquivo gerado RESTAURA — backup que nunca foi restaurado é fé, não
 * evidência.
 */
export async function gerarBackupSql(usuario: string): Promise<string> {
  const { pool } = await import('./db');
  if (!pool) throw new HttpError(503, 'Banco indisponível.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tabelas = await listarTabelasBackup(client);
    const sql = await montarBackupSql(client, tabelas, usuario);
    await client.query('COMMIT');
    return sql;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function adminBackup(req: Request, res: Response) {
  const actor = currentUser(req);
  exigirBackupGlobal(actor);
  const s = getStore();
  if (s.kind !== 'postgres') {
    throw new HttpError(409, 'O backup em arquivo só está disponível com o banco Postgres (modo demonstração usa memória).');
  }
  const { pool } = await import('./db');
  if (!pool) throw new HttpError(503, 'Banco indisponível.');

  const sql = await gerarBackupSql(actor.name);
  const data = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/sql; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="brobond-backup-${data}.sql"`);
  res.end(sql);
}

/**
 * Monta o SQL de backup/restauração. O arquivo é AUTO-CONTIDO: além dos
 * INSERTs, traz um TRUNCATE atômico e restaura dependências em duas fases, de
 * modo que aplicá-lo num banco já migrado (mas vazio) restaura o estado sem
 * violar FK — e reaplicá-lo é idempotente (recomeça do zero). As colunas
 * secretas (`senha_hash`, `mfa_secret`, tokens) ficam FORA, por política.
 */
/** Resolve ciclos de FK anuláveis em duas fases, sem desabilitar constraints. */
async function planoDeRestauracao(pool: any, tabelas: string[]) {
  const alvo = new Set(tabelas);
  const { rows } = await pool.query(`
    SELECT c.conrelid::regclass::text AS filha, c.confrelid::regclass::text AS mae,
           ARRAY(SELECT a.attname::text FROM unnest(c.conkey) AS k(attnum)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                 WHERE NOT a.attnotnull) AS anulaveis
      FROM pg_constraint c WHERE c.contype = 'f'`);
  const arestas = rows.map((r: any) => ({
    filha: String(r.filha).replace(/^public\./, '').replace(/"/g, ''),
    mae: String(r.mae).replace(/^public\./, '').replace(/"/g, ''),
    anulaveis: r.anulaveis as string[],
  })).filter((e: any) => alvo.has(e.filha) && alvo.has(e.mae));
  const caminho = (de: string, ate: string, vistos = new Set<string>()): boolean => {
    if (de === ate) return true;
    if (vistos.has(de)) return false;
    vistos.add(de);
    return arestas.some((e: any) => e.filha === de && caminho(e.mae, ate, vistos));
  };
  const diferidas = new Map<string, Set<string>>();
  const imediatas = arestas.filter((e: any) => {
    // A auto-FK hierárquica de locais não é um ciclo operacional: os pais
    // podem ser inseridos antes dos filhos. Diferir local_pai_id para NULL
    // quebraria o CHECK que exige pai em zonas/endereços.
    // Auto-FKs anuláveis também precisam de duas fases: a ordem física do
    // SELECT não é garantia de ordem pai→filho. Ex.: uma movimentação pode
    // apontar para o lançamento de estorno que foi criado depois dela.
    // locais.local_pai_id é a exceção: o CHECK de zona/endereço exige o pai
    // já no INSERT, e o snapshot acima ordena locais por profundidade.
    const autoFkAdiada = e.filha === e.mae &&
      !(e.filha === 'locais' && e.anulaveis.includes('local_pai_id'));
    const cicloEntreTabelas = e.filha !== e.mae && e.anulaveis.length && caminho(e.mae, e.filha);
    if (e.anulaveis.length && (autoFkAdiada || cicloEntreTabelas)) {
      const cols = diferidas.get(e.filha) || new Set<string>();
      for (const c of e.anulaveis) cols.add(c);
      diferidas.set(e.filha, cols);
      return false;
    }
    return true;
  });
  const visitado = new Set<string>();
  const ativos = new Set<string>();
  const ordem: string[] = [];
  const visitar = (t: string) => {
    if (ativos.has(t)) throw new HttpError(409, 'Backup: ciclo de FK não anulável exige estratégia de restauração específica.');
    if (visitado.has(t)) return;
    ativos.add(t);
    for (const e of imediatas.filter((e: any) => e.filha === t && e.mae !== t)) visitar(e.mae);
    ativos.delete(t);
    visitado.add(t);
    ordem.push(t);
  };
  for (const t of [...tabelas].sort()) visitar(t);
  return { ordem, diferidas };
}

function literalSql(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (Buffer.isBuffer(v)) return `decode('${v.toString('hex')}', 'hex')`;
  if (v instanceof Uint8Array) return `decode('${Buffer.from(v).toString('hex')}', 'hex')`;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `'${str.replace(/'/g, "''")}'`;
}

export async function montarBackupSql(pool: any, tabelas: string[], usuario: string): Promise<string> {
  // Recursos não enumeram todos os pais operacionais (ex.: gateway_cobrancas).
  // Incluir o fechamento de FKs evita backups órfãos sem criar outro ledger.
  const { rows: fks } = await pool.query(`SELECT child.relname AS filha, parent.relname AS mae
    FROM pg_constraint fk JOIN pg_class child ON child.oid = fk.conrelid
    JOIN pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_namespace ns ON ns.oid = parent.relnamespace
    WHERE fk.contype = 'f' AND ns.nspname = current_schema()`);
  const completas = new Set(tabelas.filter((t) => !TABELAS_EXCLUIDAS_BACKUP.has(t)));
  let anterior = -1;
  while (anterior !== completas.size) {
    anterior = completas.size;
    for (const fk of fks) {
      if (!completas.has(fk.filha)) continue;
      if (TABELAS_EXCLUIDAS_BACKUP.has(fk.mae)) {
        throw new HttpError(409, `Backup: a tabela ${fk.filha} depende da tabela excluída ${fk.mae}.`);
      }
      completas.add(fk.mae);
    }
  }
  tabelas = [...completas].sort();
  const linhas: string[] = [];
  linhas.push('-- ============================================');
  linhas.push('-- BROBOND ERP — backup automático');
  linhas.push(`-- Gerado em: ${new Date().toISOString()} por ${usuario.replace(/[\r\n]/g, ' ')}`);
  linhas.push('-- Aplicar num banco já migrado:  psql "$DATABASE_URL" -f este-arquivo');
  linhas.push('-- O arquivo TRUNCA e reinsere (restauração idempotente).');
  linhas.push('-- (fotos ficam fora: use UPLOAD_PROVIDER=cloudinary ou o banco guarda as suas)');
  linhas.push('-- ============================================');
  linhas.push('BEGIN;');
  linhas.push('SET LOCAL standard_conforming_strings = on;');

  // Inclui tabelas vazias para também remover resíduos do destino no restore.
  const conteudo: { tabela: string; colunas: string[]; rows: any[] }[] = [];
  for (const tabela of tabelas) {
    const colunas = (await colunasDaTabela(pool, tabela)).filter((c) => !colunaSensivel(c) || COLUNAS_INVALIDADAS.has(c));
    if (!colunas.length) continue;
    const resQ = await pool.query(`SELECT ${colunas.map((c) => `"${c}"`).join(', ')} FROM "${tabela}"`);
    const rows = resQ.rows.map((row: any) => {
      const copia = { ...row };
      // Credenciais removidas exigem reconfiguração explícita após restore.
      // Sem segredo TOTP e códigos de recuperação, o usuário deve refazer o MFA.
      if (tabela === 'usuarios' && colunas.includes('mfa_ativado_em')) copia.mfa_ativado_em = null;
      if (tabela === 'connectors' && colunas.includes('status')) copia.status = 'DISCONNECTED';
      if (tabela === 'cron_job_locks') {
        if (colunas.includes('state')) copia.state = 'RELEASED';
        if (colunas.includes('released_at')) copia.released_at = new Date();
        if (colunas.includes('expires_at')) copia.expires_at = new Date();
        if (colunas.includes('heartbeat_at')) copia.heartbeat_at = new Date();
      }
      if (tabela === 'gateway_configs' && colunas.includes('ativo')) copia.ativo = false;
      if (tabela === 'webhooks' && colunas.includes('ativo')) copia.ativo = false;
      if (tabela === 'empresa_fiscal_config' && colunas.includes('habilitado')) copia.habilitado = false;
      if (tabela === 'oauth_clients' && colunas.includes('ativo')) copia.ativo = false;
      if (tabela === 'print_agents' && colunas.includes('revoked_at')) copia.revoked_at = new Date();
      if (tabela === 'print_pairing_codes') {
        if (colunas.includes('used_at')) copia.used_at = new Date();
        if (colunas.includes('expires_at')) copia.expires_at = new Date();
      }
      return copia;
    });
    if (tabela === 'locais' && colunas.includes('local_pai_id')) {
      const porId = new Map(rows.map((row: any) => [Number(row.id), row]));
      const profundidade = (row: any, vistos = new Set<number>()): number => {
        const pai = Number(row.local_pai_id);
        if (!Number.isInteger(pai) || pai <= 0 || vistos.has(pai) || !porId.has(pai)) return 0;
        vistos.add(pai);
        return 1 + profundidade(porId.get(pai), vistos);
      };
      rows.sort((a: any, b: any) => profundidade(a) - profundidade(b) || Number(a.id) - Number(b.id));
    }
    conteudo.push({ tabela, colunas, rows });
  }
  // Ordena as tabelas de acordo com as FKs REAIS (mães antes das filhas), para
  // que a reinserção não esbarre em constraint. A ordem alfabética não serve:
  // `crm_funis` < `empresas`, mas a filha não pode vir antes da mãe.
  const { ordem, diferidas } = await planoDeRestauracao(pool, conteudo.map((c) => c.tabela));
  const conteudoOrdenado = ordem.map((t) => conteudo.find((c) => c.tabela === t)!).filter(Boolean);

  // Limpa TODAS as tabelas públicas de negócio, inclusive as excluídas do
  // conteúdo restaurado (sessões, tokens e configurações secretas), para que
  // um restore sobre banco usado não mantenha estado antigo nem credenciais.
  // O ledger de migrations é preservado: o schema-alvo já deve estar migrado.
  const { rows: tabelasLimpezaRows } = await pool.query(
    'SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename'
  );
  const tabelasLimpeza = tabelasLimpezaRows
    .map((r: any) => String(r.tablename))
    .filter((t: string) => !TABELAS_META_NAO_RESTAURAVEIS.has(t));
  linhas.push('');
  linhas.push('-- Limpeza completa: restauração idempotente (inclui tabelas de sessão/config excluídas).');
  if (tabelasLimpeza.length) linhas.push(`TRUNCATE TABLE ${tabelasLimpeza.map((t: string) => `"${t}"`).join(', ')} CASCADE;`);
  const atualizacoes: string[] = [];
  const fechamentos: string[] = [];

  for (const { tabela, colunas, rows } of conteudoOrdenado) {
    linhas.push('');
    linhas.push(`-- ${tabela}: ${rows.length} registro(s)`);
    for (const row of rows) {
      const adiar = diferidas.get(tabela) || new Set<string>();
      const valores = colunas.map((c) => literalSql(adiar.has(c) ? null : COLUNAS_INVALIDADAS.has(c) && row[c] != null ? `REVOKED_BY_RESTORE:${tabela}:${row.id}` : row[c]));
      const pendentes = [...adiar].filter((c) => row[c] != null && colunas.includes(c));
      if (pendentes.length) {
        if (row.id == null) throw new HttpError(409, 'Backup: restauração de ciclo exige chave id.');
        atualizacoes.push(`UPDATE "${tabela}" SET ${pendentes.map((c) => `"${c}" = ${literalSql(row[c])}`).join(', ')} WHERE "id" = ${literalSql(row.id)};`);
      }
      let conflito = '';
      if (tabela === 'fin_periodos_travas_empresa') {
        if (!colunas.includes('empresa_id') || !colunas.includes('versao')) {
          throw new HttpError(409, 'Backup: fin_periodos_travas_empresa não possui a chave/versão esperada.');
        }
        // Triggers financeiros podem criar a linha durante a restauração de
        // movimentos. A versão é um fencing token: nunca pode regredir.
        conflito = ' ON CONFLICT ("empresa_id") DO UPDATE SET "versao" = GREATEST("fin_periodos_travas_empresa"."versao", EXCLUDED."versao")';
      }
      const insert = `INSERT INTO "${tabela}" (${colunas.map((c) => `"${c}"`).join(', ')}) VALUES (${valores.join(', ')})${conflito};`;
      // Reconstituir o histórico antes dos fechamentos: os guards canônicos
      // continuam ativos; nenhum período é reaberto nem trigger desabilitado.
      if (tabela === 'fin_periodos_contabeis') fechamentos.push(insert);
      else linhas.push(insert);
    }
  }
  linhas.push('');
  linhas.push(...atualizacoes, ...fechamentos);
  // INSERTs com id explícito não avançam a sequence. Sem isto o primeiro
  // cadastro após o restore pode colidir com uma PK restaurada.
  for (const { tabela, colunas } of conteudoOrdenado) {
    if (!colunas.includes('id')) continue;
    const { rows: sequences } = await pool.query('SELECT pg_get_serial_sequence($1, $2) AS sequence', [tabela, 'id']);
    if (sequences[0]?.sequence) linhas.push(`SELECT setval(pg_get_serial_sequence('${tabela}', 'id'), COALESCE((SELECT MAX(id) FROM "${tabela}"), 1), EXISTS(SELECT 1 FROM "${tabela}"));`);
  }
  linhas.push('COMMIT;');
  return linhas.join('\n');
}

/** GET /api/admin/backup/info — resumo para a tela de Configurações. */
export async function backupInfo(req: Request, res: Response) {
  const actor = currentUser(req);
  exigirBackupGlobal(actor);
  const s = getStore();
  const { pool } = await import('./db');
  let registros = 0;
  let tabelas = 0;
  if (pool) {
    try {
      for (const tabela of await listarTabelasBackup(pool)) {
        const r = await pool.query(`SELECT COUNT(*)::int AS n FROM "${tabela}"`);
        registros += Number(r.rows[0]?.n || 0);
        tabelas++;
      }
    } catch {
      registros = -1;
    }
  }
  res.json({ kind: s.kind, registros, tabelas, historicoNeon: 'A retenção de histórico depende do plano e da configuração Neon; não substitui backup externo.' });
}

// ----------------------------------------------------------------------------
// GET /api/admin/backup/xlsx — exportação XLSX paginada das entidades CRUD; não substitui o backup SQL integral.
// Funciona também em modo demonstração (usa o store, não o SQL direto).
// ----------------------------------------------------------------------------
const PLANILHA_ORDENADA = [
  'produtos',
  'categorias',
  'cores',
  'tamanhos',
  'colecoes',
  'insumos',
  'fornecedores',
  'representantes',
  'clientes',
  'locais',
  'estoques',
  'estoque_insumos',
  'movimentacoes',
  'movimentacoes_insumos',
  'inventarios',
  'itens_inventario',
  'ordens',
  'itens_ordem',
  'fichas',
  'itens_ficha_tecnica',
  'compras',
  'itens_compra',
  'vendas',
  'itens_venda',
  'catalogos',
  'lancamentos_financeiros',
  'categorias_financeiras',
  'contas_financeiras',
  'investidores',
  'aportes',
  'recorrencias_financeiras',
  'usuarios',
  'auditoria',
];

export async function adminBackupXlsx(req: Request, res: Response) {
  const actor = currentUser(req);
  exigirBackupGlobal(actor);
  const ExcelJS = (await import('exceljs')).default;
  const s = getStore();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BROBOND ERP';
  wb.created = new Date();

  const chaves = Object.keys(RESOURCES).sort((a, b) => {
    const ia = PLANILHA_ORDENADA.indexOf(a);
    const ib = PLANILHA_ORDENADA.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  let linhasTotais = 0;
  await s.transaction(async (tx) => {
    for (const key of chaves) {
      const r = RESOURCES[key as keyof typeof RESOURCES];
      if (TABELAS_EXCLUIDAS_BACKUP.has(r.table)) continue;
      const colunas = colunasSegurasParaXlsx(r.fields);
      const resultado = await listarTodasAsLinhasParaXlsx(s, r, tx);
      if (!resultado.length) continue;
      const ws = wb.addWorksheet(r.table.slice(0, 28));
      const cabecalho = ['id', ...colunas.map((c) => c.name)];
      ws.columns = cabecalho.map((c) => {
        const f = colunas.find((x) => x.name === c);
        return { header: c === 'id' ? 'id' : `${c}${f?.label && f.label !== c ? ` (${f.label})` : ''}`, key: c, width: Math.max(12, Math.min(36, c.length + 6)) };
      });
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F4FA' } };
      for (const row of resultado) {
        const vals: Record<string, unknown> = {};
        for (const c of cabecalho) {
          const v = row[c];
          vals[c] = v === null || v === undefined ? undefined : typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
        }
        ws.addRow(vals);
        linhasTotais++;
      }
    }
  }, { isolation: 'repeatable read' });

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const data = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="brobond-exportacao-crud-${data}.xlsx"`);
  res.end(buf);
}
