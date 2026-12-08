import { validarDisponivelInsumo } from './producaoReservas';
import { validarConfiguracaoFrete, type ConfigFrete } from './commerce/frete';
import { validarEnderecoWms } from './wmsEnderecamento';
import { validarLote } from './loteValidacao';
// Camada de serviço: CRUD genérico + regras de negócio por módulo
// (estoque, movimentações, ordens, usuários) + auditoria.
import { randomBytes } from 'node:crypto';
import { HttpError } from './errors';
import { exigirPreservarAdministradoresGlobais, administradorElegivelParaContinuidade } from './usuarioTenant';
import { MemStore } from './memdb';
import { PgStore, isPgAvailable, translatePgError } from './pgstore';
import { hasDatabaseUrl } from './db';
import { getResource, publicMeta, RESOURCES, type Resource } from './resources';
import { validarFornecedorParaNovoPedido } from './fornecedorHomologacaoGuard';
import { labelOf, type ListParams, type ListResult, type Payload, type Row, type Store, type Tx, type TransactionOptions } from './store';
import { validatePayload } from './validate';
import { apenasDigitos, cnpjValido, cpfValido, tipoDocumento } from './documentos';
import type { Request } from 'express';
import type { AuthUser } from './auth';
import { attachImages, removeAllFiles } from './uploads';
import { erroDependencias, montarDiagnostico, temHistoricoProtegido, type DiagnosticoDependencias } from './dependencias';
import { aplicarRegrasPedido } from './itens';
import { validarRegrasComerciais } from './comercial';
import {
  anotarComercialRepresentantes,
  validarRegrasRepresentante,
} from './representantes';
import { aplicarRegrasOrdem, recalcularFichaValores, validarOrdemPayload } from './producao';
import { RESUMO_MEDIDAS_VAZIO, resumoMedidasPorGrade, statusTabelaMedidas } from './medidas';
import { hookTaxaLancamento, syncAporte, syncLancamentoCompra, syncLancamentoVenda, syncTransferencia } from './financeiro';
// CRM 3.0 — histórico de estágio e lead scoring são EFEITOS da gravação, não
// endpoints paralelos: entram na MESMA transação do CRUD (nada de trilha que
// pode "sumir" se a transação falhar).
import {
  aplicarEtapaNaOportunidade,
  normalizarAtividadeCrm,
  recalcularScoreDoLead,
  registrarHistoricoEstagio,
  resolverFunilPadrao,
} from './crm';
import { notificarAtividadeAtualizada, notificarAtividadeCriada } from './crmNotificacoes';
import { invalidarCacheCarteira } from './empresasAcesso';
import {
  aplicarFiltroEmpresa,
  aplicarFiltroCarteira,
  clienteNaCarteira,
  clienteNaCarteiraVigente,
  listarClientesDaCarteira,
  assertRegistroDaEmpresa,
  EMPRESA_PADRAO,
  assertRegistroDaEmpresaParaEscrita,
  carimbarEmpresa,
  idCarteiraDoEscopo,
  protegerCarteiraNaEdicao,
  empresaDoAtorAudit,
  empresaDoRegistroAudit,
  escopoDoAtor,
  escopoDeSistema,
  protegerEmpresaNaEdicao,
  temEscopoEmpresa,
  registroNoEscopo,
  validarReferenciasDaEmpresa,
  type EscopoEmpresa,
} from './empresa';

const PERFIL_RANK: Record<string, number> = { operador: 1, gerente: 2, admin: 3 };

let store: Store | null = null;

/**
 * PROD-DB-01.1 — seleção do store por PRONTIDÃO, nunca por mera existência do
 * pool. Se DATABASE_URL existe mas o banco não está pronto (migração falhou),
 * NÃO cair para o MemStore: isso aceitaria escritas em memória como se fossem
 * persistência real. Nesse estado `bloqueioDeProntidao` (index.ts) barra as
 * rotas de negócio antes de chegar aqui; o erro abaixo é a última linha de
 * defesa caso algum caminho interno chame o store direto.
 */
export function getStore(): Store {
  if (!store) {
    if (isPgAvailable()) store = new PgStore();
    else if (hasDatabaseUrl()) throw new HttpError(503, 'Banco de dados não está pronto.');
    // R-3: produção nunca usa memória (ver bancoAusenteEmProducao em security.ts).
    else if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Banco de dados obrigatório em produção.');
    else store = new MemStore();
  }
  return store;
}

/** Converte qualquer erro em HttpError legível para o cliente. */
export function toHttpError(e: any, r?: Resource): HttpError {
  if (e instanceof HttpError) return e;
  if (e?.type === 'entity.parse.failed') return new HttpError(400, 'JSON inválido no corpo da requisição');
  const pg = translatePgError(e, r);
  if (pg) return pg;
  if (e?.message === 'NO_DB') return new HttpError(503, 'Banco de dados indisponível.');
  // Erros de drivers e provedores podem conter SQL, tokens ou dados pessoais.
  console.error('Erro inesperado; detalhes sensíveis omitidos.');
  return new HttpError(500, 'Erro interno do servidor');
}

export type Actor = Pick<AuthUser, 'id' | 'name' | 'perfil'> & Partial<AuthUser>;

/**
 * MULTIEMPRESA: o escopo é SEMPRE derivado do ator (ou explicitamente nulo
 * para chamadas internas que já recortam por outro caminho). Nunca do corpo
 * da requisição. Ver empresa.ts.
 */
export type { EscopoEmpresa };

/** Aceita tanto um ator quanto um escopo já resolvido (ou nada). */
export type EscopoOuAtor = Actor | EscopoEmpresa | null | undefined;

/**
 * Normaliza o 3º parâmetro das funções de CRUD.
 *
 *   • `undefined` → SEM recorte. Reservado a chamadas internas que já filtram
 *     por outro caminho (jobs, BI, endpoints públicos por token).
 *   • um escopo → usado como está.
 *   • um ator → o escopo é derivado dele (nunca do corpo da requisição).
 */
export function comoEscopo(x: EscopoOuAtor): EscopoEmpresa | undefined {
  if (x === undefined || x === null) return undefined;
  if (typeof (x as EscopoEmpresa).empresaId === 'number') return x as EscopoEmpresa;
  return escopoDoAtor(x as any);
}

/** Escopo do ator — atalho explícito para as rotas HTTP. */
export function escopoDe(actor: Actor | null | undefined): EscopoEmpresa {
  return escopoDoAtor(actor as any);
}

function audit(
  tx: Tx,
  actor: Actor,
  acao: 'criar' | 'editar' | 'excluir',
  r: Resource,
  id: number | null,
  descricao: string,
  dados?: unknown,
  /** Linha do registro (create: carimbada; update/delete: ANTES) — a empresa do evento sai dela. */
  row?: Row | null
) {
  return getStore().audit(
    {
      usuario_id: actor.id || null,
      usuario: actor.name,
      acao,
      recurso: r.key,
      registro_id: id,
      descricao,
      dados,
      empresa_id: empresaDoRegistroAudit(r, row ?? null, actor),
    },
    tx
  );
}

/** Campos que mudaram entre o registro anterior e o payload (para a auditoria). */
function diff(before: Row, data: Payload): Record<string, { de: unknown; para: unknown }> {
  const out: Record<string, { de: unknown; para: unknown }> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === 'senha_hash') {
      out.senha = { de: '••••', para: '••••' };
      continue;
    }
    const prev = before[k];
    const same =
      prev === v ||
      (prev !== null && v !== null && prev !== undefined && v !== undefined && String(prev) === String(v)) ||
      (typeof prev === 'string' && typeof v === 'string' && prev.slice(0, 10) === v.slice(0, 10) && /^\d{4}-\d{2}-\d{2}/.test(v));
    if (!same) out[k] = { de: prev ?? null, para: v ?? null };
  }
  return out;
}

export type CapacidadeComercial = 'catalogos' | 'compartilhar' | 'metricas' | 'politicas' | 'aprovar';

export function podeComercial(actor: Actor, capacidade: CapacidadeComercial): boolean {
  if (actor.perfil === 'admin') return true;
  const valor = String(actor[`perm_${capacidade}` as keyof Actor] || 'herdar');
  if (valor === 'permitir') return true;
  if (valor === 'negar') return false;
  return actor.perfil === 'gerente';
}

export function exigirComercial(actor: Actor, capacidade: CapacidadeComercial) {
  if (!podeComercial(actor, capacidade)) throw new HttpError(403, 'Você não possui esta permissão comercial. Peça ao administrador para revisar sua alçada.');
}

/**
 * Quem pode alterar o PREÇO DE TABELA dentro do módulo de venda.
 *
 * Regra do ERP: o preço de tabela é referência da precificação/cadastro. Dentro
 * da venda, só o administrador — ou quem ele autorizar explicitamente em
 * `perm_preco_tabela` — pode alterá-lo. A checagem é do SERVIDOR: esconder ou
 * desabilitar o campo na tela não é autorização.
 *
 * `herdar` (padrão) NÃO libera: a autorização precisa ser explícita ('permitir')
 * ou o perfil ser admin — o padrão é negar, porque este campo afeta a
 * referência comercial e o histórico da venda.
 */
export function podeEditarPrecoTabela(actor: Actor): boolean {
  if (actor.perfil === 'admin') return true;
  return String((actor as Record<string, unknown>).perm_preco_tabela || 'herdar') === 'permitir';
}

export function checkAccess(r: Resource, actor: Actor, op: 'read' | 'create' | 'update' | 'delete') {
  if (r.key === 'catalogos') {
    if (op === 'read') {
      if (!podeComercial(actor, 'catalogos') && !podeComercial(actor, 'compartilhar') && !podeComercial(actor, 'metricas')) exigirComercial(actor, 'catalogos');
    } else exigirComercial(actor, 'catalogos');
  }
  if (r.key === 'politicas_comerciais') { exigirComercial(actor, 'politicas'); }
  const perfil = actor.perfil || 'operador';
  if (r.minPerfil && !['catalogos', 'politicas_comerciais'].includes(r.key) && (PERFIL_RANK[perfil] ?? 0) < PERFIL_RANK[r.minPerfil]) {
    throw new HttpError(403, r.minPerfil === 'admin' ? 'Apenas administradores acessam este módulo.' : 'Apenas gerentes e administradores acessam este módulo.');
  }
  if (r.adminOnly && perfil !== 'admin') {
    throw new HttpError(403, 'Apenas administradores acessam este módulo.');
  }
  // SEC-04/P1-01: o catálogo COMPARTILHADO (categorias, cores, grades,
  // tamanhos) é global — vale para todas as empresas. A LEITURA é aberta
  // (telas operacionais de venda/estoque/ordem/inventário usam /options), mas
  // a ESCRITA exige gerente/admin: um operador não reescreve a nomenclatura
  // que afeta as outras empresas. O perfil vem da identidade autenticada
  // (nunca de role/empresa_id enviados pelo cliente).
  if (op !== 'read') exigirPerfilDeEscrita(r, perfil);
  if (op !== 'read' && !r.ops[op]) {
    const verbo = op === 'create' ? 'incluir' : op === 'update' ? 'alterar' : 'excluir';
    throw new HttpError(405, `Não é possível ${verbo} registros em ${r.label}.`);
  }
  if (op === 'delete' && actor.perfil === 'operador') {
    throw new HttpError(403, 'Operadores não podem excluir registros. Peça a um gerente ou administrador.');
  }
}

/**
 * Alçada dos ENDPOINTS DE FLUXO (abrir caixa, converter proposta, autorizar
 * devolução, receber compra, expedir...).
 *
 * Diferente de `checkAccess(r, 'create'|'update'|'delete')`, não consulta
 * `r.ops` — e não é descuido. `r.ops` fechado existe justamente para impedir
 * que o CRUD genérico (POST/PUT /api/:recurso) crie ou edite esses registros
 * POR FORA do fluxo: um PUT em `pdv_caixas` não pode fechar caixa, um PUT em
 * `devolucoes` não pode autorizar. Aqui o endpoint É o caminho legítimo, então
 * o que vale é a alçada da pessoa: minPerfil, adminOnly e as permissões
 * comerciais continuam todas sendo conferidas (é o que o `read` já faz).
 */
/** Regra ÚNICA de perfil mínimo de escrita (minPerfilEscrita). */
function exigirPerfilDeEscrita(r: Resource, perfil: string): void {
  if (r.minPerfilEscrita && (PERFIL_RANK[perfil] ?? 0) < PERFIL_RANK[r.minPerfilEscrita]) {
    throw new HttpError(403, r.minPerfilEscrita === 'admin'
      ? 'Apenas administradores podem incluir, alterar ou excluir este cadastro compartilhado.'
      : 'Apenas gerentes e administradores podem incluir, alterar ou excluir este cadastro compartilhado.');
  }
}

export function checkFluxo(r: Resource, actor: Actor): void {
  checkAccess(r, actor, 'read');
}

/**
 * Alçada de ESCRITA para endpoints de fluxo com `r.ops` fechado (o CRUD
 * genérico não pode mexer no recurso, mas o endpoint É o caminho legítimo):
 * confere a mesma alçada do checkAccess — minPerfil/adminOnly/comercial via
 * leitura + minPerfilEscrita + trava de exclusão do operador — sem consultar
 * `r.ops`, que só existe para barra POST/PUT/DELETE genéricos.
 */
export function checkFluxoEscrita(r: Resource, actor: Actor, op: 'create' | 'update' | 'delete' = 'update'): void {
  const perfil = actor.perfil || 'operador';
  checkAccess(r, actor, 'read');
  exigirPerfilDeEscrita(r, perfil);
  if (op === 'delete' && perfil === 'operador') {
    throw new HttpError(403, 'Operadores não podem excluir registros. Peça a um gerente ou administrador.');
  }
}

const RECURSOS_COM_REFERENCIAS_ESTOQUE = new Set([
  'produtos', 'insumos', 'estoques', 'movimentacoes', 'movimentacoes_insumos',
  'estoque_insumos', 'inventarios', 'itens_inventario', 'compras',
  'compra_recebimentos', 'itens_compra', 'ordens', 'itens_ordem', 'fichas',
]);

/** Antes de devolver labels/joined refs, confirma que cada relação pertence ao mesmo tenant do registro raiz. */
export async function validarReferenciasDeSaida(
  r: Resource,
  rows: Row[],
  escopo: EscopoOuAtor,
  referenciasPrecarregadas?: Map<string, Set<number>>
): Promise<void> {
  if (!rows.length || !RECURSOS_COM_REFERENCIAS_ESTOQUE.has(r.key)) return;
  const s = getStore();
  const escopoNormalizado = comoEscopo(escopo);
  const refs: Array<{ field: (typeof r.fields)[number]; alvo: Resource; id: number; dono: number }> = [];
  const pendentes = new Map<string, { alvo: Resource; empresaId?: number; ids: Set<number> }>();
  for (const row of rows) {
    if (!registroNoEscopo(r, row, escopoNormalizado)) throw new HttpError(404, `${r.singular} não encontrado(a).`);
    const dono = Number(row.empresa_id ?? EMPRESA_PADRAO);
    for (const field of r.fields) {
      if (field.type !== 'ref' || !field.ref) continue;
      const valor = row[field.name];
      if (valor === undefined || valor === null || valor === '') continue;
      const id = Number(valor);
      const alvo = getResource(field.ref);
      if (!alvo || !Number.isInteger(id) || id <= 0) {
        throw new HttpError(404, `${field.label} não encontrado(a).`);
      }
      refs.push({ field, alvo, id, dono });
      const empresaId = temEscopoEmpresa(alvo) ? dono : undefined;
      const chave = `${alvo.key}:${empresaId ?? 0}`;
      if (!referenciasPrecarregadas?.has(chave)) {
        const grupo = pendentes.get(chave) ?? { alvo, empresaId, ids: new Set<number>() };
        grupo.ids.add(id);
        pendentes.set(chave, grupo);
      }
    }
    // compra_id é coluna legada inteira (não declarada como `ref` no Resource).
    if (r.key === 'movimentacoes' && row.compra_id !== undefined && row.compra_id !== null && row.compra_id !== '') {
      const id = Number(row.compra_id);
      const alvo = getResource('compras')!;
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Compra não encontrada.');
      refs.push({ field: { label: 'Compra' } as (typeof r.fields)[number], alvo, id, dono });
      const chave = `${alvo.key}:${dono}`;
      const grupo = pendentes.get(chave) ?? { alvo, empresaId: dono, ids: new Set<number>() };
      grupo.ids.add(id);
      pendentes.set(chave, grupo);
    }
  }
  const encontrados = new Map<string, Row>();
  await Promise.all([...pendentes.values()].map(async ({ alvo, empresaId, ids }) => {
    const linhas = await s.findManyByIds(alvo, [...ids], empresaId);
    for (const linha of linhas) encontrados.set(`${alvo.key}:${empresaId ?? 0}:${Number(linha.id)}`, linha);
  }));
  for (const ref of refs) {
    const empresaId = temEscopoEmpresa(ref.alvo) ? ref.dono : undefined;
    const chave = `${ref.alvo.key}:${empresaId ?? 0}`;
    const precarregado = referenciasPrecarregadas?.get(chave);
    const existe = precarregado ? precarregado.has(ref.id) : encontrados.has(`${chave}:${ref.id}`);
    if (!existe) throw new HttpError(404, `${ref.field.label} não encontrado(a).`);
  }
}

// ----------------------------------------------------------------------------
// Leitura
// ----------------------------------------------------------------------------
/**
 * UTILIZAÇÃO DA COLEÇÃO EM PRODUTOS — "N produtos" na listagem de coleções.
 *
 * Uma consulta AGREGADA (GROUP BY colecao_id) para a PÁGINA inteira, jamais uma
 * por coleção: o `countByColumn` devolve um Map id→contagem. O recorte de
 * empresa é aplicado na própria consulta, então uma empresa nunca vê a contagem
 * de produtos de outra. Campos são virtuais (não existem como coluna; servem à
 * apresentação) e nunca entram na escrita — ver `Payload`/validação.
 */
async function anotarUsoColecao(r: Resource, rows: Row[], escopo: EscopoEmpresa | null | undefined): Promise<void> {
  if (r.key !== 'colecoes' || !rows.length) return;
  const ids = rows.map((row) => Number(row.id)).filter((n) => Number.isInteger(n));
  const produtos = getResource('produtos');
  const contagens = produtos
    ? await getStore().countByColumn(produtos, 'colecao_id', ids, escopo?.empresaId)
    : new Map<number, number>();
  for (const row of rows) {
    const n = contagens.get(Number(row.id)) ?? 0;
    row.produtos_vinculados = n;
    row.em_uso = n > 0;
  }
}

export async function listRecords(r: Resource, p: ListParams, escopoOuAtor?: EscopoOuAtor) {
  const escopo = comoEscopo(escopoOuAtor);
  // Filtros virtuais do módulo Usuários (status consolidado, MFA, senha, acesso):
  // a tabela de usuários é pequena, então filtra em JS sobre a lista completa
  // — com total e paginação corretos — em vez de aproximar na página atual.
  if (r.key === 'usuarios') return listUsuariosFiltrados(p, escopo);
  // MULTIEMPRESA: o recorte entra como filtro obrigatório (AND) e descarta
  // qualquer `f.empresa_id` que o cliente tenha tentado injetar.
  // A06-14: o mesmo vale para a CARTEIRA — o representante só lista a própria.
  const carteiraTemporalClientes = r.key === 'clientes' && escopo !== undefined && idCarteiraDoEscopo(escopo) !== null;
  const params: ListParams = {
    ...p,
    filter: carteiraTemporalClientes
      ? aplicarFiltroEmpresa(r, p.filter, escopo)
      : aplicarFiltroCarteira(r, aplicarFiltroEmpresa(r, p.filter, escopo), escopo),
  };
  // REPRESENTANTES 2.0: `f.equipe_id` e a busca pelo NOME DA EQUIPE são
  // filtros VIRTUAIS (a composição vive em `equipe_membros`, não em uma coluna
  // duplicada no cadastro). O caminho dedicado devolve lista/total/paginação
  // corretos — e, quando não há recorte por equipe, a listagem segue 100% SQL.
  const out = carteiraTemporalClientes
    ? await listarClientesDaCarteira(getStore(), r, p, escopo!)
    : (r.key === 'representantes' ? await listRepresentantesPorEquipe(r, params, escopo) : null)
      ?? (await getStore().list(r, params));
  // Segurança de tenant primeiro: se alguma referência não pertence ao tenant do
  // registro raiz, a listagem termina em 404 — não se gasta consulta anotando
  // linha que não será devolvida.
  await validarReferenciasDeSaida(r, out.rows, escopo);
  // Síncrona e sem I/O: roda antes do lote paralelo (era uma linha solta entre
  // os awaits e não pode ser perdida na reorganização).
  anotarStatusSenha(r, out.rows);
  // PERF-04 — ANOTAÇÕES INDEPENDENTES EM PARALELO.
  //
  // Cada anotador grava campos VIRTUAIS distintos na mesma linha (fotos,
  // uso, tamanhos, saldo). Antes eram awaits em série: a tela pagava a soma de
  // todos os round-trips (`/api/produtos` numa instância distante do banco:
  // 2 consultas = 2×RTT, mas nas telas de grades/insumos chegavam a 6).
  // Em paralelo, o custo é o MAIOR deles, não a soma.
  //
  // `anotarGrades` fica de fora deste lote porque LÊ `uso_vinculado` — campo
  // escrito por `anotarUsoVinculado` — para compor o rótulo de uso; roda logo
  // depois, preservando a regra atual.
  await Promise.all([
    attachImages(r, out.rows),
    anotarUsoLocal(r, out.rows),
    anotarUsoVinculado(r, out.rows, escopo),
    anotarUsoColecao(r, out.rows, escopo),
    attachGradeTamanhos(r, out.rows),
    anotarEstoqueInsumos(r, out.rows, escopo),
    // Equipe vigente e carteira: projeção em lote (uma consulta por tabela),
    // recortada pela empresa ativa — nunca um N+1.
    r.key === 'representantes'
      ? anotarComercialRepresentantes(getStore(), out.rows, escopo)
      : Promise.resolve(),
  ]);
  await anotarGrades(r, out.rows, escopo);
  // Outbox payload é de processamento interno e pode conter dados sensíveis.
  if (r.key === 'commerce_outbox') for (const row of out.rows) delete row.payload;
  return out;
}

/**
 * LISTAGEM DE REPRESENTANTES × EQUIPE — recorte VIRTUAL.
 *
 * `f.equipe_id` e a busca pelo nome da equipe não existem como coluna em
 * `representantes` (e NÃO devem existir: equipe é estrutura organizacional,
 * com vigência, em `equipes_comerciais`/`equipe_membros`). Este caminho:
 *
 *   1. resolve os representantes das equipes que casam o recorte (UMA consulta
 *      em `equipe_membros` + UMA busca de equipes por texto);
 *   2. combina com a listagem normal do store (`q`/filtros de coluna reais);
 *   3. pagina a UNIÃO em memória, com `total` correto.
 *
 * Devolve `null` quando não há recorte por equipe — aí a listagem continua
 * sendo uma única consulta SQL paginada. O número de consultas é CONSTANTE
 * (não cresce com a quantidade de representantes).
 */
async function listRepresentantesPorEquipe(
  r: Resource,
  params: ListParams,
  escopo: EscopoEmpresa | undefined
): Promise<ListResult | null> {
  const filtro = (params.filter || {}) as Record<string, unknown>;
  const equipeId = filtro.equipe_id === undefined || filtro.equipe_id === null || filtro.equipe_id === ''
    ? null
    : Number(filtro.equipe_id);
  const termo = (params.q || '').trim();
  // Sem recorte por equipe e sem termo de busca, a listagem É SQL puro.
  if (!equipeId && !termo) return null;

  const s = getStore();
  const empresaId = escopo?.empresaId ?? EMPRESA_PADRAO;
  const membros = getResource('equipe_membros');
  const equipes = getResource('equipes_comerciais');
  if (!membros || !equipes) return null;

  // Representantes vinculados à equipe pedida (se houver).
  let daEquipe: Set<number> | null = null;
  if (equipeId) {
    if (!Number.isInteger(equipeId) || equipeId <= 0) return { rows: [], total: 0, page: params.page, pageSize: params.pageSize };
    const lista = await s.list(membros, {
      page: 1,
      pageSize: 50_000,
      filter: { empresa_id: empresaId, equipe_id: equipeId, status: 'ativo' },
    });
    daEquipe = new Set(
      lista.rows
        .filter((m) => !m.saida)
        .map((m) => Number(m.representante_id))
        .filter((n) => Number.isInteger(n) && n > 0)
    );
    if (!daEquipe.size) return { rows: [], total: 0, page: params.page, pageSize: params.pageSize };
  }

  // Busca pelo NOME da equipe: só entra se houver equipe que case os termos.
  // Sem equipe casando e sem `f.equipe_id`, a busca segue pelo caminho SQL
  // normal (os campos `search: true` do recurso) — o recorte virtual nunca
  // intercepta uma busca comum.
  let porNomeDeEquipe: Set<number> | null = null;
  if (termo) {
    const encontradas = await s.list(equipes, {
      page: 1,
      pageSize: 200,
      q: termo,
      filter: { empresa_id: empresaId },
    });
    if (!encontradas.rows.length && !equipeId) return null;
    if (encontradas.rows.length) {
      const ids = new Set(encontradas.rows.map((e) => Number(e.id)));
      const lista = await s.list(membros, { page: 1, pageSize: 50_000, filter: { empresa_id: empresaId, status: 'ativo' } });
      porNomeDeEquipe = new Set(
        lista.rows
          .filter((m) => ids.has(Number(m.equipe_id)) && !m.saida)
          .map((m) => Number(m.representante_id))
      );
    }
  }

  if (!daEquipe && !porNomeDeEquipe) return null;

  // Base: filtros de coluna reais (sem o virtual) e o recorte de empresa.
  const { equipe_id: _equipe, ...reais } = filtro;
  const baseFilter = { ...reais, empresa_id: empresaId };
  const colunas = await s.list(r, {
    page: 1,
    pageSize: 50_000,
    filter: baseFilter,
    sort: params.sort,
    dir: params.dir,
  });

  // Busca textual direta (quando há `q`, o store aplica os campos search:true).
  const diretos = termo
    ? await s.list(r, { page: 1, pageSize: 50_000, q: termo, filter: baseFilter, sort: params.sort, dir: params.dir })
    : null;

  const porId = new Map<number, Row>();
  const incluir = (row: Row) => {
    const id = Number(row.id);
    if (!Number.isInteger(id)) return;
    if (daEquipe && !daEquipe.has(id)) return;
    const casaTexto = !params.q
      ? true
      : (diretos?.rows.some((d) => Number(d.id) === id) ?? false) || (porNomeDeEquipe?.has(id) ?? false);
    if (!casaTexto) return;
    porId.set(id, row);
  };
  for (const row of colunas.rows) incluir(row);
  for (const row of diretos?.rows ?? []) incluir(row);

  const rows = [...porId.values()];
  // Ordenação: preserva o campo pedido; sem pedido, mantém a ordem do recurso.
  const sort = params.sort;
  if (sort) {
    const sinal = (params.dir || 'asc').toLowerCase() === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const va = a[sort];
      const vb = b[sort];
      const na = Number(va);
      const nb = Number(vb);
      if (Number.isFinite(na) && Number.isFinite(nb) && va !== null && vb !== null && va !== '' && vb !== '') return (na - nb) * sinal;
      return String(va ?? '').localeCompare(String(vb ?? ''), 'pt-BR') * sinal;
    });
  }

  const total = rows.length;
  const inicio = (params.page - 1) * params.pageSize;
  return { rows: rows.slice(inicio, inicio + params.pageSize), total, page: params.page, pageSize: params.pageSize };
}

/**
 * SALDO, MÍNIMO E ÚLTIMA MOVIMENTAÇÃO DOS INSUMOS — dados DERIVADOS da ficha.
 *
 * Nenhum destes valores é coluna de `insumos`: o saldo e o mínimo vivem em
 * `estoque_insumos` e o histórico em `movimentacoes_insumos`. Sem agregação, a
 * ficha teria de consultar insumo a insumo — o N+1 que o ERP precisa evitar.
 *
 * TUDO é resolvido em consultas de NÚMERO CONSTANTE para a página inteira:
 *   • `sumByColumn`        — saldo somado por insumo (GROUP BY);
 *   • `ultimosPorColuna`   — a linha de saldo (para o MÍNIMO) e a movimentação
 *     mais recente (geral e só de ENTRADA), via DISTINCT ON.
 * O recorte de empresa é sempre o da empresa ativa: saldo, mínimo e histórico
 * de outra empresa jamais aparecem (multiempresa preservada).
 *
 * Campos anotados:
 *   estoque_saldo            saldo real (null = nunca movimentado)
 *   estoque_min              mínimo cadastrado em `estoque_insumos`
 *   estoque_status           sem_registro | sem_estoque | abaixo_minimo | normal
 *   ultima_movimentacao      data da movimentação mais recente
 *   ultima_movimentacao_tipo entrada | saida | ajuste
 *   ultimo_custo_entrada     custo unitário da última ENTRADA
 *   ultima_entrada_em        data da última ENTRADA (a "última compra" do insumo)
 */
async function anotarEstoqueInsumos(r: Resource, rows: Row[], escopo?: EscopoEmpresa): Promise<void> {
  if (r.key !== 'insumos' || !rows.length) return;
  const saldos = getResource('estoque_insumos');
  const movs = getResource('movimentacoes_insumos');
  const ids = rows.map((row) => Number(row.id)).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return;
  const empresaId = escopo?.empresaId ?? Number(rows[0].empresa_id ?? EMPRESA_PADRAO);
  const s = getStore();
  const [porInsumo, saldoRow, ultimaMov, ultimaEntrada] = await Promise.all([
    saldos ? s.sumByColumn(saldos, 'insumo_id', 'quantidade', ids, empresaId) : Promise.resolve(new Map<number, number>()),
    saldos ? s.ultimosPorColuna(saldos, 'insumo_id', 'id', ids, empresaId) : Promise.resolve(new Map<number, Row>()),
    movs ? s.ultimosPorColuna(movs, 'insumo_id', 'data', ids, empresaId) : Promise.resolve(new Map<number, Row>()),
    movs ? s.ultimosPorColuna(movs, 'insumo_id', 'data', ids, empresaId, { tipo: 'entrada' }) : Promise.resolve(new Map<number, Row>()),
  ]);
  for (const row of rows) {
    const id = Number(row.id);
    const saldo = porInsumo.get(id);
    // `null` = insumo sem saldo registrado (nunca movimentado). A coluna mostra
    // "—" nesse caso; ZERO saldo (movimentado e baixado) é um número real.
    row.estoque_saldo = saldo === undefined ? null : Number(saldo);

    const linhaSaldo = saldoRow.get(id);
    const minimo = linhaSaldo?.estoque_min === null || linhaSaldo?.estoque_min === undefined ? null : Number(linhaSaldo.estoque_min);
    row.estoque_min = minimo;
    row.estoque_status = situacaoEstoque(saldo === undefined ? null : Number(saldo), minimo, linhaSaldo !== undefined);

    const mov = ultimaMov.get(id);
    row.ultima_movimentacao = mov?.data ?? null;
    row.ultima_movimentacao_tipo = mov?.tipo ?? null;
    // Sinaliza à PÁGINA de edição que o custo médio já é DADO CALCULADO (há
    // histórico de compra/entrada): o formulário o apresenta como leitura, sem
    // deixar editar o que a compra forma. Sem histórico, segue editável.
    row.estoque_tem_movimentacao = ultimaMov.has(id);

    const entrada = ultimaEntrada.get(id);
    row.ultimo_custo_entrada = entrada?.custo_unitario === null || entrada?.custo_unitario === undefined ? null : Number(entrada.custo_unitario);
    row.ultima_entrada_em = entrada?.data ?? null;
  }
}

/** Situação do estoque a partir do saldo real e do mínimo cadastrado. */
export function situacaoEstoque(
  saldo: number | null,
  minimo: number | null,
  temRegistro: boolean
): 'sem_registro' | 'sem_estoque' | 'abaixo_minimo' | 'normal' {
  if (!temRegistro || saldo === null) return 'sem_registro';
  if (saldo <= 0) return 'sem_estoque';
  if (minimo !== null && minimo > 0 && saldo < minimo) return 'abaixo_minimo';
  return 'normal';
}

/**
 * UTILIZAÇÃO do cadastro (coluna "Utilização" da listagem).
 *
 * O recurso declara em `resources.ts` QUEM aponta para ele (`uso`). A contagem
 * é real e vem da MESMA agregação usada pelos demais cadastros
 * (`Store.countByColumn`, um GROUP BY por página) — nada de SQL paralelo nem de
 * número de exemplo. Quando o recurso dependente é multiempresa (produtos), a
 * contagem é recortada pela empresa ativa: o número mostrado é o da operação de
 * quem está lendo, nunca o total das outras empresas (multiempresa preservada).
 *
 * Campo anotado:
 *   uso_vinculado        número exato de registros dependentes
 *   uso_vinculado_label  contagem já com o substantivo ("18 produtos")
 *
 * SEM N+1: UMA consulta agrupada por empresa envolvida para a página inteira,
 * e não um `countWhere` por linha.
 */
async function anotarUsoVinculado(r: Resource, rows: Row[], escopo?: EscopoEmpresa): Promise<void> {
  const uso = r.uso;
  if (!uso || !rows.length) return;
  const dependente = getResource(uso.recurso);
  if (!dependente) return;
  const s = getStore();
  const escopado = temEscopoEmpresa(dependente);
  // Linhas agrupadas pela empresa que vale para a contagem. Cadastros
  // compartilhados (cores, grades) não têm empresa: um único grupo, uma
  // consulta. Recurso tenantado mantém a regra antiga (empresa ativa, senão a
  // empresa do próprio registro).
  const grupos = new Map<number, Row[]>();
  for (const row of rows) {
    const empresaId = escopado ? (escopo?.empresaId ?? Number(row.empresa_id ?? EMPRESA_PADRAO)) : 0;
    const grupo = grupos.get(empresaId);
    if (grupo) grupo.push(row);
    else grupos.set(empresaId, [row]);
  }
  for (const [empresaId, grupo] of grupos) {
    const ids = grupo.map((row) => Number(row.id));
    const contagem = await s.countByColumn(dependente, uso.campo, ids, escopado ? empresaId : undefined);
    for (const row of grupo) {
      const total = contagem.get(Number(row.id)) ?? 0;
      row.uso_vinculado = total;
      row.uso_vinculado_label = `${total} ${total === 1 ? uso.singular : uso.plural}`;
    }
  }
}

/** Lista de usuários com filtro por status consolidado, MFA, senha e/ou período de acesso (admin). */
/**
 * Usuários são identidades globais, mas o vínculo de acesso é multiempresa.
 * Sem consolidação, só aparecem/operam contas cujo conjunto inteiro de vínculos
 * está restrito à empresa ativa. Conta compartilhada entre tenants é uma
 * identidade global: exige consolidação explícita para leitura e escrita.
 */
async function listarVinculosEmpresa(usuarioId?: number, tx?: Tx): Promise<Row[]> {
  const r = getResource('usuario_empresas');
  if (!r) return [];
  const pageSize = 1000;
  const rows: Row[] = [];
  for (let page = 1; page <= 1000; page++) {
    const result = await getStore().list(r, {
      page,
      pageSize,
      ...(usuarioId ? { filter: { usuario_id: usuarioId } } : {}),
    }, tx);
    rows.push(...result.rows);
    if (page * pageSize >= result.total) return rows;
  }
  // Fail closed: nunca liberar contas se a leitura dos vínculos ficou truncada.
  throw new HttpError(503, 'Não foi possível validar todos os vínculos de empresas dos usuários.');
}

async function usuarioDentroDoEscopo(
  row: Row,
  escopo: EscopoEmpresa | undefined,
  tx?: Tx
): Promise<boolean> {
  if (!escopo) return true;
  const padrao = Number(row.empresa_id) > 0 ? Number(row.empresa_id) : EMPRESA_PADRAO;
  const links = await listarVinculosEmpresa(Number(row.id), tx);
  const empresas = new Set<number>([padrao]);
  for (const link of links) {
    const id = Number(link.empresa_id);
    if (Number.isInteger(id) && id > 0) empresas.add(id);
  }
  const todasPermitidas = [...empresas].every((id) => escopo.permitidas.includes(id));
  const atravessaEmpresas = [...empresas].some((id) => id !== escopo.empresaId);
  if (!escopo.consolidado && !escopo.adminGrupo && row.pode_consolidar === true) return false;
  return todasPermitidas && (!atravessaEmpresas || escopo.consolidado || escopo.adminGrupo === true);
}

export async function filtrarUsuariosNoEscopo(rows: Row[], escopo: EscopoEmpresa | undefined): Promise<Row[]> {
  if (!escopo || !rows.length) return rows;
  const links = await listarVinculosEmpresa();
  const porUsuario = new Map<number, Set<number>>();
  for (const link of links) {
    const usuarioId = Number(link.usuario_id);
    const empresaId = Number(link.empresa_id);
    if (!Number.isInteger(usuarioId) || usuarioId <= 0 || !Number.isInteger(empresaId) || empresaId <= 0) continue;
    const ids = porUsuario.get(usuarioId) ?? new Set<number>();
    ids.add(empresaId);
    porUsuario.set(usuarioId, ids);
  }
  return rows.filter((row) => {
    const padrao = Number(row.empresa_id) > 0 ? Number(row.empresa_id) : EMPRESA_PADRAO;
    const ids = new Set<number>([padrao, ...(porUsuario.get(Number(row.id)) || [])]);
    const todasPermitidas = [...ids].every((id) => escopo.permitidas.includes(id));
    const atravessaEmpresas = [...ids].some((id) => id !== escopo.empresaId);
    if (!escopo.consolidado && !escopo.adminGrupo && row.pode_consolidar === true) return false;
    return todasPermitidas && (!atravessaEmpresas || escopo.consolidado || escopo.adminGrupo === true);
  });
}

async function exigirUsuarioNoEscopo(row: Row, escopo: EscopoEmpresa | undefined, tx?: Tx, modo: 'leitura' | 'escrita' = 'leitura'): Promise<void> {
  // Resolve primeiro a cobertura completa do ator para não diferenciar uma
  // identidade inexistente de outra existente fora das empresas autorizadas.
  if (!(await usuarioDentroDoEscopo(row, escopo, tx))) {
    throw new HttpError(404, 'Usuário não encontrado(a).');
  }
  if (escopo?.consolidado && modo === 'escrita') {
    throw new HttpError(403, 'A visão consolidada é somente leitura. Altere identidades com a empresa-raiz ativa.');
  }
  if (modo === 'escrita' && escopo && !escopo.adminGrupo && row.pode_consolidar === true) {
    throw new HttpError(403, 'Conta com privilégio de consolidação exige administrador da empresa-raiz para alterações.');
  }
}

async function listUsuariosFiltrados(p: ListParams, escopo: EscopoEmpresa | undefined) {
  const r = getResource('usuarios')!;
  const { status, mfa, parado30d, senha, acesso, ...base } = p.filter || {};
  const store = getStore();
  const pageSize = 5000;
  const primeira = await store.list(r, { q: p.q, page: 1, pageSize, sort: p.sort, dir: p.dir, filter: base });
  const candidatos = [...primeira.rows];
  const paginas = Math.ceil(primeira.total / pageSize);
  for (let page = 2; page <= paginas; page++) {
    const proxima = await store.list(r, { q: p.q, page, pageSize, sort: p.sort, dir: p.dir, filter: base });
    if (!proxima.rows.length) {
      throw new HttpError(503, 'Não foi possível carregar a lista completa de usuários com segurança. Tente novamente.');
    }
    candidatos.push(...proxima.rows);
  }
  const noEscopo = await filtrarUsuariosNoEscopo(candidatos, escopo);
  await attachImages(r, noEscopo);
  anotarStatusSenha(r, noEscopo);
  let rows = noEscopo;
  if (typeof status === 'string' && status) rows = rows.filter((row) => row.status_conta === status);
  if (typeof senha === 'string' && senha) rows = rows.filter((row) => row.senha_status === senha);
  if (mfa === 'sim') rows = rows.filter((row) => !!row.mfa_ativado_em);
  else if (mfa === 'nao') rows = rows.filter((row) => !row.mfa_ativado_em);

  const agora = Date.now();
  if (typeof acesso === 'string' && acesso) {
    if (acesso === 'recente') {
      rows = rows.filter((row) => row.ultimo_login && agora - new Date(String(row.ultimo_login)).getTime() <= 7 * 86400000);
    } else if (acesso === 'parado30d') {
      const ha30d = agora - 30 * 24 * 3600_000;
      rows = rows.filter((row) => {
        if (row.ativo === false || !row.senha_definida_em) return false;
        const loginMs = row.ultimo_login ? new Date(String(row.ultimo_login)).getTime() : 0;
        return !loginMs || loginMs < ha30d;
      });
    } else if (acesso === 'nunca') {
      rows = rows.filter((row) => !row.ultimo_login);
    }
  } else if (parado30d === 'sim') {
    const ha30d = agora - 30 * 24 * 3600_000;
    rows = rows.filter((row) => {
      if (row.ativo === false || !row.senha_definida_em) return false;
      const loginMs = row.ultimo_login ? new Date(String(row.ultimo_login)).getTime() : 0;
      return !loginMs || loginMs < ha30d;
    });
  }
  const total = rows.length;
  const start = (p.page - 1) * p.pageSize;
  return { rows: rows.slice(start, start + p.pageSize), total, page: p.page, pageSize: p.pageSize };
}

export async function getRecord(r: Resource, id: number, escopoOuAtor?: EscopoOuAtor) {
  const escopo = comoEscopo(escopoOuAtor);
  const filtro = aplicarFiltroEmpresa(r, { id }, escopo) || { id };
  const store = getStore();
  // Primeiro prova a posse com uma busca já recortada pelo tenant. Só depois
  // usa get() para carregar os labels/joins do recurso, sem expor IDs alheios.
  const posse = await store.findOneWhere(r, filtro);
  if (!posse) throw new HttpError(404, `${r.singular} não encontrado(a).`);
  if (r.key === 'usuarios') await exigirUsuarioNoEscopo(posse, escopo);
  const row = await store.get(r, id);
  if (!row) throw new HttpError(404, `${r.singular} não encontrado(a).`);
  // Clientes usam autorização temporal; o assert síncrono legado não é fonte de verdade.
  if (r.key === 'clientes' && escopo && idCarteiraDoEscopo(escopo) !== null) {
    if (!(await clienteNaCarteira(store, id, escopo))) throw new HttpError(404, 'Cliente não encontrado(a).');
  } else {
    assertRegistroDaEmpresa(r, row, escopo);
  }
  await validarReferenciasDeSaida(r, [row], escopo);
  await attachImages(r, [row]);
  anotarStatusSenha(r, [row]);
  await anotarUsoLocal(r, [row]);
  await anotarUsoVinculado(r, [row], escopo);
  await attachGradeTamanhos(r, [row]);
  await anotarGrades(r, [row], escopo);
  await anotarEstoqueInsumos(r, [row], escopo);
  if (r.key === 'representantes') await anotarComercialRepresentantes(getStore(), [row], escopo);
  if (r.key === 'commerce_outbox') delete row.payload;
  return row;
}

/**
 * Colunas "Senha" e "Status" da lista de usuários: mostram o ESTADO do acesso,
 * nunca o valor. A senha é guardada em hash Argon2id (mão única) — nem um
 * administrador consegue vê-la ou recuperá-la.
 *   senha_status: convite_pendente | provisoria | propria
 *   status_conta: ativo | convite_pendente | convite_expirado | provisoria |
 *                 bloqueado | expirado | inativo
 */
function anotarStatusSenha(r: Resource, rows: Row[]) {
  if (r.key !== 'usuarios') return;
  const agora = Date.now();
  for (const row of rows) {
    row.senha_status = !row.senha_definida_em ? 'convite_pendente' : row.trocar_senha ? 'provisoria' : 'propria';
    const conviteExpirado = row.convite_expira_em ? new Date(String(row.convite_expira_em)).getTime() < agora : false;
    row.convite_expirado = conviteExpirado;
    const bloqueado = row.bloqueio_manual === true || (!!row.bloqueado_ate && new Date(String(row.bloqueado_ate)).getTime() > agora);
    const expirado = !!row.acesso_expira_em && new Date(String(row.acesso_expira_em)).getTime() < agora;
    row.conta_bloqueada = bloqueado;
    row.acesso_expirado = expirado;
    row.status_conta =
      row.ativo === false
        ? 'inativo'
        : bloqueado
          ? 'bloqueado'
          : expirado
            ? 'expirado'
            : !row.senha_definida_em
              ? conviteExpirado
                ? 'convite_expirado'
                : 'convite_pendente'
              : row.trocar_senha
                ? 'provisoria'
                : 'ativo';
  }
}

/**
 * `GET /api/meta` com as opções que vivem no BANCO resolvidas para a empresa.
 *
 * Um campo `select` pode declarar `optionsFrom: { resource: 'crm_etapas', ... }`.
 * Nesse caso a lista estática de `resources.ts` é apenas SEMENTE: aqui ela é
 * substituída pelas linhas REAIS da empresa da sessão (só ativas, na ordem do
 * cadastro). É assim que a etapa cadastrada hoje aparece amanhã no formulário
 * de oportunidade — sem alterar código e sem lista escondida no cliente.
 *
 * Cuidado obrigatório: `publicMeta()` devolve os MESMOS objetos de
 * `RESOURCES`; mutar `field.options` ali vazaria a empresa A para a empresa B.
 * Por isso os campos são clonados antes de qualquer escrita.
 */
export async function metaComOpcoesDinamicas(escopo: EscopoEmpresa) {
  const publico = publicMeta();
  const meta: typeof publico = {};
  for (const [key, recurso] of Object.entries(publico)) {
    meta[key] = { ...recurso, fields: recurso.fields.map((f) => ({ ...f })) };
  }

  const cache = new Map<string, { value: string; label: string }[]>();
  for (const recurso of Object.values(meta)) {
    for (const campo of recurso.fields) {
      const fonte = campo.optionsFrom;
      if (!fonte) continue;
      const alvo = getResource(fonte.resource);
      if (!alvo) continue;
      const chaveCache = `${alvo.key}`;
      let opcoes = cache.get(chaveCache);
      if (!opcoes) {
        const filtro: Record<string, unknown> = { empresa_id: escopo.empresaId };
        const linhas = (await getStore().list(alvo, { page: 1, pageSize: 5000, filter: filtro })).rows;
        const campoValor = fonte.value ?? 'id';
        const campoLabel = fonte.label ?? alvo.labelFields[0] ?? campoValor;
        const apenasAtivas = fonte.onlyActive !== false;
        const temAtivo = alvo.fields.some((f) => f.name === 'ativo');
        opcoes = linhas
          .filter((row) => !(apenasAtivas && temAtivo && row.ativo === false))
          .slice()
          .sort((a, b) => {
            const oa = Number(a.ordem ?? 0) || 0;
            const ob = Number(b.ordem ?? 0) || 0;
            if (oa !== ob) return oa - ob;
            return String(a[campoLabel] ?? '').localeCompare(String(b[campoLabel] ?? ''));
          })
          .map((row) => ({ value: String(row[campoValor] ?? ''), label: String(row[campoLabel] ?? row[campoValor] ?? '') }))
          .filter((o) => o.value !== '');
        cache.set(chaveCache, opcoes);
      }
      // Sem cadastro na empresa: mantém a semente estática (compatibilidade).
      if (opcoes.length) campo.options = opcoes;
    }
  }
  return meta;
}

export async function optionsFor(r: Resource, escopoOuAtor?: EscopoOuAtor) {
  const escopo = comoEscopo(escopoOuAtor);
  if (!temEscopoEmpresa(r)) return getStore().options(r);
  // Selects só oferecem registros da empresa ativa: escolher é o primeiro
  // passo para referenciar, e referenciar entre empresas é proibido.
  const filtro = aplicarFiltroEmpresa(r, undefined, escopo);
  if (!filtro) return getStore().options(r);
  const { rows } = await getStore().list(r, { page: 1, pageSize: 2000, filter: filtro, sort: r.orderBy?.field, dir: r.orderBy?.dir });
  const temAtivo = r.fields.some((f) => f.name === 'ativo');
  return rows.map((row) => ({
    value: Number(row.id),
    label: labelOf(r, row) + (temAtivo && row.ativo === false ? ' (inativo)' : ''),
  }));
}

// ----------------------------------------------------------------------------
// Grades de tamanhos (muitos-para-muitos grade × tamanho)
// ----------------------------------------------------------------------------

export type GradeInfo = {
  gradeId: number;
  gradeNome: string;
  tamanhos: { id: number; codigo: string }[];
};

/** Anexa `tamanhos` (ids) e `tamanhos__label` (códigos) aos registros de grades. */
async function attachGradeTamanhos(r: Resource, rows: Row[], tx?: Tx): Promise<void> {
  if (r.key !== 'grades' || !rows.length) return;
  const s = getStore();
  const [todos, itens] = await Promise.all([
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 1000 }, tx),
    s.list(RESOURCES.grade_tamanhos, { page: 1, pageSize: 10000, sort: 'ordem', dir: 'asc' }, tx),
  ]);
  const codigoPor = new Map(todos.rows.map((t) => [Number(t.id), String(t.codigo || '')]));
  const porGrade = new Map<number, number[]>();
  for (const it of itens.rows) {
    const g = Number(it.grade_id);
    if (!porGrade.has(g)) porGrade.set(g, []);
    porGrade.get(g)!.push(Number(it.tamanho_id));
  }
  for (const row of rows) {
    const ids = porGrade.get(Number(row.id)) ?? [];
    row.tamanhos = ids;
    row.tamanhos_total = ids.length;
    // Sequência na ordem cadastrada ("P · M · G · GG"): é a leitura que interessa
    // na listagem — a ordem faz parte do domínio (grade_tamanhos.ordem).
    row.tamanhos__label = ids.map((id) => codigoPor.get(id) ?? `#${id}`).join(' · ');
  }
}

/**
 * GRADES — coluna MEDIDAS e utilização por CATEGORIAS da listagem.
 *
 * Duas informações estruturais que a tela mostra ao lado dos tamanhos, ambas
 * em lote (número fixo de consultas, independente do tamanho da página — nunca
 * uma consulta por grade):
 *
 *   • estado da tabela de medidas (`medidas_status`/`medidas_pct`/...), lido da
 *     MESMA função que alimenta GET /api/grades/medidas-resumo (medidas.ts) —
 *     nenhuma regra de completude duplicada;
 *   • quantas categorias usam a grade como padrão (`uso_categorias`), que soma
 *     à utilização por produtos (`uso_vinculado`, anotado por `anotarUsoVinculado`).
 *
 * A grade é catálogo GLOBAL; os PRODUTOS são da empresa ativa — a contagem de
 * produtos nunca mistura empresas (multiempresa preservada).
 */
async function anotarGrades(r: Resource, rows: Row[], escopo?: EscopoEmpresa): Promise<void> {
  if (r.key !== 'grades' || !rows.length) return;
  const s = getStore();
  const categorias = getResource('categorias')!;
  const ids = rows.map((row) => Number(row.id));
  // Duas leituras AGREGADAS para a página inteira (nunca uma por grade):
  // o resumo de medidas de todas as grades e as categorias que usam cada uma
  // delas como padrão. `categorias` é catálogo global (sem empresa_id), então
  // não há recorte de empresa aqui — o recorte vale para os PRODUTOS, anotados
  // por `anotarUsoVinculado`.
  const [medidasPorGrade, usoCategorias] = await Promise.all([
    resumoMedidasPorGrade(),
    s.countByColumn(categorias, 'grade_id', ids),
  ]);
  for (const row of rows) {
    const gid = Number(row.id);
    const resumo = medidasPorGrade.get(gid) ?? RESUMO_MEDIDAS_VAZIO;
    row.medidas_colunas = resumo.colunas;
    row.medidas_celulas_total = resumo.celulas_total;
    row.medidas_celulas_preenchidas = resumo.celulas_preenchidas;
    row.medidas_pct = resumo.pct;
    row.medidas_atualizada_em = resumo.atualizada_em;
    row.medidas_status = statusTabelaMedidas(resumo);

    const nCategorias = usoCategorias.get(gid) ?? 0;
    row.uso_categorias = nCategorias;
    // A utilização da grade tem duas origens reais (produto e categoria): o
    // rótulo mostra as duas, e o número continua sendo o de produtos da empresa.
    row.uso_vinculado_label = rotuloUsoGrades(Number(row.uso_vinculado ?? 0), nCategorias);
  }
  // `escopo` documenta a regra de tenant da contagem de produtos (anotada por
  // `anotarUsoVinculado`); nada aqui é recalculado por linha.
  void escopo;
}

/** Rótulo de utilização da grade: "32 produtos · 3 categorias" (só o que existe). */
export function rotuloUsoGrades(produtos: number, categorias: number): string {
  const partes: string[] = [];
  if (produtos > 0) partes.push(`${produtos} ${produtos === 1 ? 'produto' : 'produtos'}`);
  if (categorias > 0) partes.push(`${categorias} ${categorias === 1 ? 'categoria' : 'categorias'}`);
  return partes.join(' · ');
}

/**
 * Substitui os tamanhos de uma grade pelos ids fornecidos (ordem = posição).
 *
 * A ordem recebida É a ordem gravada (`ordem` = 1..N) — é ela que define a
 * sequência dos tamanhos no estoque, na tabela de medidas e no catálogo.
 * Ids repetidos são descartados mantendo a PRIMEIRA ocorrência: `grade_tamanhos`
 * tem UNIQUE (grade_id, tamanho_id), então uma duplicata derrubaria o salvamento
 * inteiro (ou criaria duas linhas no modo demonstração).
 */
async function syncGradeTamanhos(gradeId: number, tamanhoIds: number[], tx: Tx): Promise<void> {
  const s = getStore();
  const unicos: number[] = [];
  const vistos = new Set<number>();
  for (const bruto of tamanhoIds) {
    const id = Number(bruto);
    if (!Number.isInteger(id) || id <= 0 || vistos.has(id)) continue;
    vistos.add(id);
    unicos.push(id);
  }
  const existentes = await s.list(RESOURCES.grade_tamanhos, { page: 1, pageSize: 1000, filter: { grade_id: gradeId } }, tx);
  for (const it of existentes.rows) await s.remove(RESOURCES.grade_tamanhos, Number(it.id), tx);
  let ordem = 1;
  for (const t of unicos) {
    await s.insert(RESOURCES.grade_tamanhos, { grade_id: gradeId, tamanho_id: t, ordem }, tx);
    ordem += 1;
  }
}

/** Resolve a grade efetiva de um produto (produto.grade_id ?? categoria.grade_id). */
export async function gradeDoProduto(produto: Row, tx?: Tx): Promise<GradeInfo | null> {
  const s = getStore();
  let gradeId = Number(produto.grade_id) || 0;
  if (!gradeId && Number(produto.categoria_id)) {
    const cat = await s.findOneWhere(RESOURCES.categorias, { id: produto.categoria_id }, tx);
    gradeId = Number(cat?.grade_id) || 0;
  }
  if (!gradeId) return null;
  const grade = await s.findOneWhere(RESOURCES.grades, { id: gradeId }, tx);
  if (!grade) return null;
  const [todos, itens] = await Promise.all([
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 1000 }),
    s.list(RESOURCES.grade_tamanhos, { page: 1, pageSize: 1000, filter: { grade_id: gradeId }, sort: 'ordem', dir: 'asc' }, tx),
  ]);
  const codigoPor = new Map(todos.rows.map((t) => [Number(t.id), String(t.codigo || '')]));
  const tamanhos = itens.rows.map((it) => ({
    id: Number(it.tamanho_id),
    codigo: codigoPor.get(Number(it.tamanho_id)) ?? `#${it.tamanho_id}`,
  }));
  return { gradeId, gradeNome: String(grade.nome || `#${gradeId}`), tamanhos };
}

/**
 * O tamanho precisa existir na grade efetiva do produto (a do produto, senão a
 * da categoria). A tela já filtra, mas planilha de importação, integração e
 * chamada direta à API não passam pela tela — é aqui que a mistura PP–GG com
 * 36–48 para de verdade. Produto sem grade fica de fora (ainda não organizado).
 */
export async function validarTamanhoNaGrade(produtoId: number, tamanhoId: number | null, tx: Tx | undefined, escopo: EscopoEmpresa): Promise<void> {
  if (!Number.isInteger(produtoId) || produtoId <= 0) throw new HttpError(404, 'Produto não encontrado.');
  const s = getStore();
  const produto = await s.findOneWhere(RESOURCES.produtos, { id: produtoId, empresa_id: escopo.empresaId }, tx);
  if (!produto) throw new HttpError(404, 'Produto não encontrado.');
  if (tamanhoId === null) return;
  if (!Number.isInteger(tamanhoId) || tamanhoId <= 0) throw new HttpError(404, 'Tamanho não encontrado.');
  const tamanho = await s.findOneWhere(RESOURCES.tamanhos, { id: tamanhoId }, tx);
  if (!tamanho) throw new HttpError(404, 'Tamanho não encontrado.');
  const grade = await gradeDoProduto(produto, tx);
  if (!grade || !grade.tamanhos.length) return;
  if (grade.tamanhos.some((t) => t.id === tamanhoId)) return;
  throw new HttpError(
    400,
    `O tamanho "${String(tamanho.codigo ?? `#${tamanhoId}`)}" não faz parte da grade "${grade.gradeNome}" de ${String(produto.sku ?? `#${produtoId}`)}.`,
    {
      tamanho_id:
        `A grade aceita: ${grade.tamanhos.map((t) => t.codigo).join(', ')}. ` +
        'Se o produto pertence a outra grade, ajuste a grade no cadastro dele.',
    }
  );
}

// ----------------------------------------------------------------------------
// Escrita (com regras por módulo)
// ----------------------------------------------------------------------------
/**
 * `ctx.req` é opcional: serve para os links disparados por efeitos colaterais
 * (convite de acesso por e-mail) saírem com a origem absoluta correta quando
 * APP_URL não está configurada.
 */
/** Plano de contas em dois níveis: a categoria-pai não pode ser a própria nem ter avô. */
async function validarCategoriaPai(r: Resource, data: Row, before: Row | null, tx: Tx): Promise<void> {
  if (data.pai_id === undefined || data.pai_id === null || data.pai_id === '') return;
  const s = getStore();
  const paiId = Number(data.pai_id);
  if (before && paiId === Number(before.id)) {
    throw new HttpError(400, 'A categoria não pode ser pai de si mesma.', { pai_id: 'Escolha outra categoria' });
  }
  const pai = await s.findOneWhere(r, { id: paiId }, tx);
  if (!pai) throw new HttpError(404, 'Categoria-pai não encontrada.', { pai_id: 'Categoria inexistente' });
  if (pai.pai_id) {
    throw new HttpError(400, `“${String(pai.nome)}” já é uma subcategoria — o plano de contas tem dois níveis. Vincule a uma categoria principal.`, { pai_id: 'Já é subcategoria' });
  }
}

// ----------------------------------------------------------------------------
/**
 * PLANO DE CONTAS — hierarquia, sem ciclo e tipo coerente.
 *
 * Regras que o banco não expressa sozinho (a FK simples não impede ciclo nem
 * exige pai sintético):
 *   1. a conta não pode ser pai de si mesma;
 *   2. o pai precisa existir NO MESMO tenant (a FK simples não isola empresa);
 *   3. subir a cadeia de pais não pode voltar à própria conta (ciclo);
 *   4. o pai precisa ser SINTÉTICA — conta com filhas só agrupa;
 *   5. uma conta que já tem filhas não pode virar ANALÍTICA.
 * Nunca inventa um pai: sem pai informado, a conta é raiz.
 */
async function validarContaContabil(data: Row, before: Row | null, empresaId: number, tx: Tx): Promise<void> {
  const s = getStore();
  const r = getResource('plano_contas')!;
  const temPai = data.pai_id !== undefined && data.pai_id !== null && data.pai_id !== '';
  const idAtual = before ? Number(before.id) : null;
  const tipo = String(data.tipo ?? before?.tipo ?? 'analitica');

  if (temPai) {
    const paiId = Number(data.pai_id);
    if (idAtual !== null && paiId === idAtual) {
      throw new HttpError(400, 'A conta não pode ser pai de si mesma.', { pai_id: 'Escolha outra conta' });
    }
    const pai = await s.findOneWhere(r, { id: paiId, empresa_id: empresaId }, tx);
    if (!pai) throw new HttpError(404, 'Conta-pai não encontrada nesta empresa.', { pai_id: 'Conta inexistente' });
    if (String(pai.tipo) !== 'sintetica') {
      throw new HttpError(400, `A conta-pai “${String(pai.codigo)} ${String(pai.nome)}” é analítica — conta com filhas precisa ser sintética.`, { pai_id: 'Precisa ser sintética' });
    }
    // Ciclo: sobe a cadeia de pais; se chegar à conta atual, formaria um ciclo.
    const visitados = new Set<number>();
    let cursor: Row | null = pai;
    while (cursor) {
      const cursorId = Number(cursor.id);
      if (idAtual !== null && cursorId === idAtual) {
        throw new HttpError(400, 'Hierarquia inválida: a conta-pai escolhida descende desta conta (ciclo).', { pai_id: 'Criaria um ciclo' });
      }
      if (visitados.has(cursorId)) break; // plano já corrompido a montante: não trava aqui
      visitados.add(cursorId);
      const paiDeCursor: unknown = cursor.pai_id;
      const proximoId: number | null = paiDeCursor === undefined || paiDeCursor === null || paiDeCursor === '' ? null : Number(paiDeCursor);
      cursor = proximoId === null ? null : (await s.findOneWhere(r, { id: proximoId, empresa_id: empresaId }, tx)) ?? null;
    }
  }

  if (before && tipo === 'analitica') {
    const filhas = await s.countWhere(r, { empresa_id: empresaId, pai_id: idAtual }, tx);
    if (filhas > 0) {
      throw new HttpError(409, `A conta tem ${filhas} conta(s) filha(s) — uma conta com filhas não pode ser analítica.`, { tipo: 'Mantenha sintética enquanto tiver filhas' });
    }
  }
}

// ----------------------------------------------------------------------------
/**
 * LANÇAMENTO — classificação contábil coerente.
 * A conta contábil (quando informada no formulário genérico) precisa existir no
 * plano DA EMPRESA e ser ANALÍTICA: lançar em conta sintética é erro de
 * escrituração. A conta e a natureza andam juntas (o banco confere os dois).
 */
async function validarClassificacaoLancamento(data: Row, empresaId: number, tx: Tx): Promise<void> {
  const contaId = data.conta_contabil_id;
  if (contaId === undefined || contaId === null || contaId === '') return;
  const conta = await getStore().findOneWhere(getResource('plano_contas')!, { id: Number(contaId), empresa_id: empresaId }, tx);
  if (!conta) throw new HttpError(404, 'Conta contábil não encontrada nesta empresa.', { conta_contabil_id: 'Conta inexistente' });
  if (String(conta.tipo) !== 'analitica') {
    throw new HttpError(422, `A conta "${String(conta.codigo)} ${String(conta.nome)}" é sintética — só conta analítica recebe lançamento.`, { conta_contabil_id: 'Precisa ser analítica' });
  }
}

// ----------------------------------------------------------------------------
// CLIENTES — regras PF/PJ do cadastro profissional.
//
// O modelo (pessoa + cnpj_cpf + razao_social/nome_fantasia) já existe desde a
// migração 0021; aqui está a coerência que a UI nova garante e que o SERVIDOR
// precisa validar de novo — nunca se confia só no front:
//   1) nomes sem espaços duplicados ou sobras nas bordas;
//   2) pessoa × documento coerentes (PF usa CPF, PJ usa CNPJ), com dígito
//      verificador conferido (já feito em validatePayload, reforçado aqui para
//      pegar também a troca de `pessoa` em edição);
//   3) documento único POR EMPRESA — o índice parcial
//      `uq_clientes_documento_empresa` é a garantia última no PostgreSQL; esta
//      checagem dá a mensagem amigável (e cobre o modo memória).
//      O mesmo documento em EMPRESAS diferentes continua permitido.
// ----------------------------------------------------------------------------

/** Colapsa espaços duplicados e remove sobras das bordas. */
export function normalizarEspacosTexto(v: unknown): string {
  return String(v ?? '').trim().replace(/\s{2,}/g, ' ');
}

/**
 * Cliente da MESMA empresa com o mesmo documento (comparação por dígitos —
 * cadastros legados podem guardar o documento com máscara).
 */
export async function clientePorDocumento(
  doc: unknown,
  empresaId: number,
  excluirId: number | null = null,
  tx?: Tx
): Promise<Row | null> {
  const digitos = apenasDigitos(doc);
  if (!digitos) return null;
  const r = getResource('clientes')!;
  const lista = await getStore().list(r, { page: 1, pageSize: 100000, filter: { empresa_id: empresaId } }, tx);
  return (
    lista.rows.find((row) => Number(row.id) !== Number(excluirId ?? -1) && apenasDigitos(row.cnpj_cpf) === digitos) ?? null
  );
}

/**
 * Regras de negócio do cadastro de clientes. `data` é MUTÁVEL (normalizações
 * entram no próprio payload gravado). `body` bruto permite distinguir "pessoa
 * não informada" (integração legada) de "pessoa escolhida" (formulário novo).
 */
export async function validarRegrasCliente(
  data: Payload,
  before: Row | null,
  empresaId: number,
  opts: { body?: unknown; tx?: Tx } = {}
): Promise<void> {
  // 1) Textos limpos — nomes brasileiros passam intactos; só o lixo de espaços sai.
  for (const campo of ['nome', 'razao_social', 'nome_fantasia', 'rg_ie', 'im', 'suframa', 'logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'observacoes']) {
    if (typeof data[campo] === 'string') data[campo] = normalizarEspacosTexto(data[campo]);
  }

  const body = (opts.body && typeof opts.body === 'object' ? opts.body : {}) as Record<string, unknown>;
  const informouPessoa = Object.prototype.hasOwnProperty.call(body, 'pessoa');
  const docAnterior = before ? apenasDigitos(before.cnpj_cpf) : '';
  const documento = data.cnpj_cpf !== undefined ? apenasDigitos(data.cnpj_cpf) : docAnterior;

  // 2) Coerência pessoa × documento.
  if (documento) {
    let pessoa = String(data.pessoa ?? before?.pessoa ?? 'pj');
    // Compatibilidade: integração antiga que não conhece `pessoa` e manda um
    // CPF puro nasce como PF (mesmo critério do backfill do schema).
    if (!before && !informouPessoa && pessoa === 'pj' && documento.length === 11) {
      pessoa = 'pf';
      data.pessoa = 'pf';
    }
    if (pessoa === 'pf' && !cpfValido(documento)) {
      const msg = tipoDocumento(documento) === 'cnpj' ? 'Pessoa física deve usar CPF.' : 'CPF inválido.';
      throw new HttpError(400, msg, { cnpj_cpf: msg }, 'cliente_documento_invalido');
    }
    if (pessoa === 'pj' && !cnpjValido(documento)) {
      const msg = tipoDocumento(documento) === 'cpf' ? 'Pessoa jurídica deve usar CNPJ.' : 'CNPJ inválido.';
      throw new HttpError(400, msg, { cnpj_cpf: msg }, 'cliente_documento_invalido');
    }
  }

  // 3) Duplicidade por empresa — só quando o documento entra ou muda de verdade.
  if (documento && (!before || documento !== docAnterior)) {
    const existente = await clientePorDocumento(documento, empresaId, before ? Number(before.id) : null, opts.tx);
    if (existente) {
      const rotulo = documento.length === 11 ? 'CPF' : 'CNPJ';
      const msg = `Já existe um cliente cadastrado com este ${rotulo}.`;
      throw new HttpError(409, msg, { cnpj_cpf: msg }, 'cliente_duplicado');
    }
  }
}

/**
 * CRM 3.0 — ESTÁGIO × STATUS DA OPORTUNIDADE (hardening do funil).
 *
 * `etapa` (posição no funil) e `status` (desfecho) são dimensões SEPARADAS —
 * uma oportunidade pode estar em "negociação" e aberta, ganha ou perdida. O que
 * não pode acontecer é o histórico ser reescrito:
 *
 *   1) oportunidade FECHADA (ganha/perdida) não muda de estágio. Reabrir é uma
 *      decisão de negócio legítima (status → aberta) e, nesse caso, o funil
 *      volta a andar; o que se recusa é reescrever o estágio de um desfecho já
 *      registrado, escondendo por onde a negociação passou;
 *   2) `motivo_perda_id` só existe em oportunidade PERDIDA — ao ganhar ou
 *      reabrir, o motivo é limpo (não fica um "motivo" órfão no registro);
 *   3) fechar preenche `data_fechamento` (se ainda vazia) e reabrir limpa a
 *      data: ela descreve o desfecho vigente, não um histórico paralelo.
 *
 * A validação de vocabulário (CHECK no banco + `select` no recurso) continua
 * sendo a primeira linha; aqui fica só a coerência ENTRE os dois campos.
 */
function normalizarOportunidadeCrm(data: Payload, before: Row | null): void {
  const fechada = (s: string | null) => s === 'ganha' || s === 'perdida';
  const statusAtual = before ? String(before.status ?? 'aberta') : null;

  // Reabrir (status → aberta) é a única porta que devolve o movimento no funil;
  // enquanto o desfecho continuar fechado, o estágio é histórico.
  const continuaFechada = data.status === undefined || fechada(String(data.status));
  if (before && fechada(statusAtual) && continuaFechada && data.etapa !== undefined && String(data.etapa) !== String(before.etapa)) {
    throw new HttpError(
      409,
      'Oportunidade fechada (ganha/perdida) não muda de estágio. Reabra a oportunidade antes de movê-la no funil.',
      { etapa: 'Estágio congelado após o fechamento.' }
    );
  }

  // Sem mudança de status declarada, nada mais é derivado.
  if (data.status === undefined) return;
  const statusNovo = String(data.status);

  // Motivo de perda pertence apenas ao desfecho "perdida".
  if (statusNovo !== 'perdida') data.motivo_perda_id = null;

  if (fechada(statusNovo)) {
    const jaTinha = before && before.data_fechamento !== null && before.data_fechamento !== undefined && String(before.data_fechamento) !== '';
    if (!data.data_fechamento && !jaTinha) data.data_fechamento = new Date().toISOString().slice(0, 10);
  } else if (before && before.data_fechamento) {
    data.data_fechamento = null;
  }
}

/**
 * O corpo CRU informou `probabilidade`? Necessário porque o schema dá default 0
 * a esse campo — sem isso, "não informado" e "informado como zero" ficariam
 * indistinguíveis e a probabilidade da ETAPA nunca seria aplicada.
 */
function probabilidadeFoiInformada(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const bruto = (body as Record<string, unknown>).probabilidade;
  return bruto !== undefined && bruto !== null && bruto !== '';
}

/**
 * P3-04/0060 — CONVERSÃO DE UNIDADE NÃO SE INVENTA.
 *
 * Regras (espelham os CHECKs da migration 0060 e acrescentam o que só a base
 * sabe): fator positivo, unidades diferentes, as duas unidades precisam existir
 * no catálogo DA EMPRESA e pertencer à MESMA GRANDEZA. Converter metro para
 * quilo é erro de cadastro, não operação.
 */
async function validarConversaoDeUnidade(data: Row, empresaId: number, tx?: Tx): Promise<void> {
  const de = String(data.de_codigo ?? '').trim().toLowerCase();
  const para = String(data.para_codigo ?? '').trim().toLowerCase();
  const fator = Number(data.fator ?? 0);
  if (!Number.isFinite(fator) || fator <= 0) {
    throw new HttpError(400, 'O fator de conversão precisa ser maior que zero.', { fator: 'Maior que zero' });
  }
  if (!de || !para) {
    throw new HttpError(400, 'Informe a unidade de origem e a de destino.', { de_codigo: 'Obrigatório', para_codigo: 'Obrigatório' });
  }
  if (de === para) {
    throw new HttpError(400, 'Origem e destino iguais não formam conversão.', { para_codigo: 'Precisa ser diferente de "De"' });
  }
  const s = getStore();
  const { rows } = await s.list(getResource('unidades_medida')!, { page: 1, pageSize: 1000, filter: { empresa_id: empresaId } }, tx);
  const porCodigo = new Map(rows.map((u) => [String(u.codigo ?? '').trim().toLowerCase(), u]));
  const unidadeDe = porCodigo.get(de);
  const unidadePara = porCodigo.get(para);
  if (!unidadeDe || !unidadePara) {
    throw new HttpError(400, 'A unidade informada não existe no catálogo desta empresa.', {
      de_codigo: unidadeDe ? undefined : 'Não cadastrada',
      para_codigo: unidadePara ? undefined : 'Não cadastrada',
    });
  }
  if (String(unidadeDe.grandeza ?? '') !== String(unidadePara.grandeza ?? '')) {
    throw new HttpError(
      400,
      `Grandezas diferentes (${unidadeDe.grandeza} × ${unidadePara.grandeza}): não há conversão possível entre elas.`,
      { para_codigo: 'Mesma grandeza da origem' }
    );
  }
}

export async function createRecord(r: Resource, body: unknown, actor: Actor, ctx: { req?: Request; escopo?: EscopoOuAtor; cyclicCounting?: Record<string, unknown>; tx?: Tx } = {}): Promise<Row> {
  const data = validatePayload(r, body, 'create');
  if (r.key === 'lancamentos_financeiros' && data.documento_origem_recurso === 'fin_importacoes_contabeis') throw new HttpError(409, 'Partidas importadas só podem ser criadas pelo fluxo contábil.');
  const s = getStore();
  if (r.key === 'commerce_configuracoes') validarConfiguracaoFrete(data as ConfigFrete);
  // CRM 3.0: oportunidade perdida exige motivo de perda (espelha o CHECK
  // `crm_oportunidades_perda_exige_motivo` do banco; aqui falha rápido com 400
  // e campo identificado, em vez de deixar o PostgreSQL rejeitar no commit).
  if (r.key === 'crm_oportunidades') {
    normalizarOportunidadeCrm(data, null);
    if (data.status === 'perdida' && !data.motivo_perda_id) {
      throw new HttpError(400, 'Informe o motivo da perda.', { motivo_perda_id: 'Obrigatório quando o status é perdida.' });
    }
  }
  // MULTIEMPRESA: a empresa do novo registro é decidida pelo SERVIDOR.
  const escopo = ctx.escopo === undefined ? escopoDe(actor) : (comoEscopo(ctx.escopo) ?? escopoDeSistema());
  carimbarEmpresa(r, data, escopo);
  if (r.key === 'usuarios' && escopo.consolidado) {
    throw new HttpError(403, 'A visão consolidada é somente leitura. Crie identidades com uma empresa específica ativa.');
  }
  // A06-14: um representante só cria linha em nome da própria carteira. A
  // imposição e a recusa do valor do corpo acontecem dentro da transação.
  const carteiraImposta = idCarteiraDoEscopo(escopo);
  // Metadados da contagem cíclica são sempre derivados pelo endpoint de fluxo,
  // nunca aceitos de campos do formulário genérico.
  if (r.key === 'inventarios' && ctx.cyclicCounting) Object.assign(data, ctx.cyclicCounting);
  let conviteLink: string | undefined;
  let conviteEntregue = false;
  try {
    const executarTransacao = async (tx:Tx) => {
      if (r.key === 'commerce_configuracoes' && data.checkout_usuario_id) {
        const { responsavelCheckout } = await import('./commerce/checkout-base');
        await responsavelCheckout(escopo.empresaId, data);
      }
      // Regras específicas
      if (r.key === 'usuarios') {
        // A conta nasce vinculada à empresa ativa do criador; o cliente não
        // escolhe nem injeta empresa_id no formulário.
        (data as Record<string, unknown>).empresa_id = escopo.empresaId;
        await prepareUserPayload(data, null, actor, tx, escopo);
      }
      if (r.key === 'catalogos') await prepareCatalogosPayload(data, null, actor);
      if (r.key === 'politicas_comerciais') prepararPoliticaComercial(data, null);
      if (r.key === 'unidade_conversoes') await validarConversaoDeUnidade(data, escopo.empresaId, tx);
      if (r.key === 'crm_atividades') normalizarAtividadeCrm(data, null);
      if (r.key === 'crm_oportunidades') {
        await resolverFunilPadrao(s, tx, escopo.empresaId, data);
        // ETAPA CONFIGURÁVEL (0057): resolve a etapa contra o CADASTRO da
        // empresa — grava `etapa_id` (referência) e a chave em `etapa`, e
        // aplica a probabilidade da etapa quando o chamador não informou.
        await aplicarEtapaNaOportunidade(s, tx, escopo, data, null, {
          probabilidadeInformada: probabilidadeFoiInformada(body),
        });
      }
      if (r.key === 'movimentacoes') return createMovimentacao(data, actor, tx, escopo);
      if (r.key === 'movimentacoes_insumos') return createMovimentacaoInsumo(data, actor, tx, escopo);
      if (r.key === 'estoques') {
        await resolveLocal(data, tx, escopo);
        await validarTamanhoNaGrade(Number(data.produto_id), data.tamanho_id == null ? null : Number(data.tamanho_id), tx, escopo);
        await ensureUniqueStock(data, null, tx, escopo);
        await garantirSaldoNaoNegativo(data, null);
      }
      if (r.key === 'inventarios') {
        await resolveLocal(data, tx, escopo);
        // Abrir um inventário é sempre abrir: `status` é readonly na API e o
        // DEFAULT 'aberto' só existe no Postgres, então no modo demonstração o
        // registro nascia sem status e o snapshot do saldo nunca rodava.
        if (data.status === undefined || data.status === null || data.status === '') data.status = 'aberto';
      }
      // COMPRAS 3.0 — fornecedor suspenso/bloqueado não recebe pedido NOVO.
      // (A regra vale só na criação: pedido existente segue o curso.)
      if (r.key === 'compras') {
        if (data.status !== undefined && data.status !== 'pendente') throw new HttpError(409, 'A compra deve nascer pendente; aprovação e recebimento têm operações próprias.');
        await validarFornecedorParaNovoPedido(s, data.fornecedor_id ? Number(data.fornecedor_id) : null, escopo.empresaId, tx);
      }
      // O estado fiscal pertence aos endpoints de NF-e: o formulário não cria nota.
      if (r.key === 'vendas') for (const k of ['nfe_status', 'nfe_numero', 'nfe_emitida_em', 'nfe_provider']) delete data[k];
      if (r.key === 'locais') {
        await validarNomeLocalSemColisaoCaixa(data, null, tx, escopo);
        await ensureLocalPadraoUnico(data, null, tx, escopo);
      }
      if (r.key === 'ordens') await validarOrdemPayload(data, null);
      // Lançamento: taxa da operadora → líquido calculado antes de gravar
      if (r.key === 'lancamentos_financeiros') hookTaxaLancamento(data, null);
      if (r.key === 'lancamentos_financeiros') await validarClassificacaoLancamento(data, escopo.empresaId, tx);
      if (r.key === 'categorias_financeiras') await validarCategoriaPai(r, data, null, tx);
      if (r.key === 'plano_contas') await validarContaContabil(data, null, escopo.empresaId, tx);
      if (r.key === 'clientes') await validarRegrasCliente(data, null, Number(data.empresa_id ?? escopo.empresaId), { body, tx });
      // REPRESENTANTE 2.0 — código comercial, PF/PJ, documento único por
      // empresa, contato/endereço canônicos e status × desligamento.
      if (r.key === 'representantes') await validarRegrasRepresentante(s, data, null, Number(data.empresa_id ?? escopo.empresaId), { body, tx });
      if (r.key === 'transferencias_financeiras' && Number(data.conta_origem_id) === Number(data.conta_destino_id)) {
        throw new HttpError(400, 'Origem e destino precisam ser contas diferentes.', { conta_destino_id: 'Escolha outra conta' });
      }

      const gradeTamanhos = r.key === 'grades' ? ((data.tamanhos as number[]) || []) : null;
      if (gradeTamanhos) delete data.tamanhos;

      // Nenhum id enviado pelo cliente fura o escopo: toda referência para um
      // recurso com empresa precisa pertencer à MESMA empresa ativa.
      await validarReferenciasDaEmpresa(r, data, escopo, (alvo, alvoId, empresaId, t) => s.findOneWhere(alvo, { id: alvoId, empresa_id: empresaId }, t), tx);
      if (escopo.carteira != null && data.cliente_id !== undefined && data.cliente_id !== null && data.cliente_id !== '') {
        if (!(await clienteNaCarteiraVigente(s, Number(data.cliente_id), escopo, tx))) throw new HttpError(404, 'Cliente não encontrado nesta empresa.');
      }
      if (r.key === 'locais') await validarEnderecoWms(s, escopo.empresaId, data, null, tx);
      if (r.key === 'lotes') await validarLote(s, escopo.empresaId, data, null, tx);
      if (r.key === 'lotes') data.criado_por = actor.id || null;

      // MASTER (MA-02..MA-07): integridade de domínio comercial — hierarquia sem
      // ciclo, carteira sem sobreposição, meta sem período ambíguo, participações
      // somando no máximo 100%. As mesmas funções valem para PUT (abaixo).
      await validarRegrasComerciais(r, data, null, s, escopo, tx);
      // A06-14: um representante só cria linha na PRÓPRIA carteira. O valor do
      // corpo (que poderia apontar para outro representante) é recusado; vazio
      // é simplesmente carimbado. A tentativa vira 403 explícito em vez de uma
      // linha silenciosamente trocada.
      if (carteiraImposta !== null) {
        const dono = data[r.escopo!];
        const informado = dono !== undefined && dono !== null && dono !== '' && Number(dono) > 0;
        if (informado && Number(dono) !== carteiraImposta) {
          throw new HttpError(403, 'Você só pode lançar registros na sua própria carteira.');
        }
        data[r.escopo!] = carteiraImposta;
      }

      const row = await s.insert(r, data, tx);
      // Cadastro criado pelo próprio representante recebe, na mesma transação,
      // vínculo temporal inicial de 100%. O campo legado não concede acesso.
      if (r.key === 'clientes' && carteiraImposta !== null) {
        const vinculo = getResource('representante_cliente')!;
        const vinculoData: Row = {
          empresa_id: escopo.empresaId,
          cliente_id: Number(row.id),
          representante_id: carteiraImposta,
          inicio: new Date().toISOString().slice(0, 10),
          fim: null,
          status: 'ativo',
          prioridade: 1,
          participacao_pct: 100,
          observacao: 'Carteira inicial criada junto ao cadastro do cliente.',
        };
        const escopoInterno = { ...escopo, carteira: null };
        await validarRegrasComerciais(vinculo, vinculoData, null, s, escopoInterno, tx);
        const vinculoCriado = await s.insert(vinculo, vinculoData, tx);
        await audit(tx, actor, 'criar', vinculo, Number(vinculoCriado.id), 'Vínculo inicial de carteira criado junto ao cliente.', {
          cliente_id: Number(row.id),
          representante_id: carteiraImposta,
          participacao_pct: 100,
        }, vinculoCriado);
      }
      if (r.key === 'locais') await garantirLocalPadrao(tx, escopo);
      if (r.key === 'grades' && gradeTamanhos) await syncGradeTamanhos(Number(row.id), gradeTamanhos, tx);

      if (r.key === 'estoques' && Number(row.quantidade) !== 0) {
        await s.insert(
          getResource('movimentacoes')!,
          { empresa_id: escopo.empresaId, tipo: 'ajuste', produto_id: row.produto_id, tamanho_id: row.tamanho_id, local: row.local, local_id: row.local_id ?? null, quantidade: Number(row.quantidade), motivo: 'Saldo inicial (cadastro de estoque)', usuario_id: actor.id || null },
          tx
        );
      }
      if (r.key === 'ordens') {
        const full = (await s.get(r, row.id, tx)) ?? row;
        await aplicarRegrasOrdem(null, full, data, { id: actor.id || null, name: actor.name, perfil: actor.perfil }, tx, escopo, { forcar: false });
      }
      if (r.key === 'fichas') {
        await recalcularFichaValores(Number(row.id), tx, escopo);
      }
      if (r.key === 'inventarios' && row.status === 'aberto') {
        await abrirInventarioSnapshot(row, actor, tx, escopo);
      }
      if (r.key === 'vendas' || r.key === 'compras') {
        await aplicarRegrasPedido(r.key === 'vendas' ? 'venda' : 'compra', null, row, data, { id: actor.id || null, name: actor.name }, tx, escopo);
        const full = (await s.get(r, row.id, tx)) ?? row;
        await (r.key === 'vendas' ? syncLancamentoVenda : syncLancamentoCompra)(null, full, data, { id: actor.id || null, name: actor.name }, tx);
      }
      if (r.key === 'aportes') {
        await syncAporte(null, row, actor, tx);
      }
      // Transferência → par espelho (saída na origem, entrada no destino)
      if (r.key === 'transferencias_financeiras') {
        const full = (await s.get(r, row.id, tx)) ?? row;
        await syncTransferencia(null, full, actor, tx);
      }

      // Convite de acesso: usuário criado sem senha recebe um link por e-mail
      // para definir a própria senha (48 h). Quando o e-mail não pode sair
      // (sem SMTP ou SMTP com falha), o link volta na resposta da criação
      // (`convite_link`) para entrega manual, em vez de ficar só no console.
      if (r.key === 'usuarios' && !row.senha_hash) {
        const { gerarConvite } = await import('./usuariosAdmin');
        const convite = await gerarConvite(row, { id: actor.id || 0, name: actor.name }, tx, ctx.req);
        conviteLink = convite.link;
        conviteEntregue = convite.entregue;
      }

      // CRM 3.0 — a oportunidade nasce com o PRIMEIRO registro do histórico
      // (estágio anterior nulo) e o lead nasce com score calculado.
      if (r.key === 'crm_oportunidades') {
        await registrarHistoricoEstagio(s, tx, {
          empresaId: Number(row.empresa_id ?? escopo.empresaId),
          oportunidadeId: Number(row.id),
          estagioAnterior: null,
          estagioAnteriorId: null,
          estagioNovo: String(row.etapa ?? ''),
          estagioNovoId: row.etapa_id === null || row.etapa_id === undefined ? null : Number(row.etapa_id),
          funilId: row.funil_id === null || row.funil_id === undefined ? null : Number(row.funil_id),
          statusAnterior: null,
          statusNovo: row.status ? String(row.status) : null,
          usuarioId: actor.id ?? null,
          usuarioNome: actor.name ?? null,
          observacao: 'Abertura da oportunidade',
        });
      }
      if (r.key === 'crm_leads') {
        await recalcularScoreDoLead(s, tx, Number(row.id), Number(row.empresa_id ?? escopo.empresaId), row);
      }
      // CRM 9.2 — ciclo de vida: a atividade criada gera notificação INTERNA ao
      // responsável, na MESMA transação (sem conector externo).
      if (r.key === 'crm_atividades') {
        await notificarAtividadeCriada(row, tx);
      }
      await audit(tx, actor, 'criar', r, row.id, `${r.singular} ${labelOf(r, row)} incluído(a)`, sanitize(data), row);
      const final = (await s.get(r, row.id, tx)) ?? row;
      if (conviteLink) (final as Row).convite_link = conviteLink;
      await attachGradeTamanhos(r, [final], tx);
      return final;
    };
    const criado = ctx.tx !== undefined ? await executarTransacao(ctx.tx) : await s.transaction(executarTransacao);
    // Pós-commit: integrações (fire-and-forget — nunca derrubam a resposta).
    if (r.key === 'usuarios') {
      const conta = {
        usuario_id: Number(criado.id),
        nome: String(criado.nome || ''),
        email: String(criado.email || ''),
        perfil: String(criado.perfil || ''),
        por: String(actor.name || ''),
      };
      void import('./webhooks')
        .then((m) => m.disparar('usuario.criado', conta, m.empresaDoContexto(actor)))
        .catch(() => undefined);
      if (conviteEntregue) {
        void import('./webhooks')
          .then((m) => m.disparar('usuario.convite_enviado', conta, m.empresaDoContexto(actor)))
          .catch(() => undefined);
      }
    }
    return criado;
  } catch (e) {
    throw toHttpError(e, r);
  }
}

export type UpdateOpts = { forcar?: boolean; escopo?: EscopoOuAtor; isolation?: TransactionOptions['isolation'] };

export async function updateRecord(r: Resource, id: number, body: unknown, actor: Actor, opts: UpdateOpts = {}): Promise<Row> {
  const data = validatePayload(r, body, 'update');
  const s = getStore();
  // CRM 3.0: oportunidade perdida exige motivo de perda (espelha o CHECK do banco).
  // A coerência estágio × status é aplicada depois de ler o registro atual
  // (abaixo, com `before`), porque depende do desfecho anterior.
  // A empresa de um registro NUNCA muda por um PUT.
  protegerEmpresaNaEdicao(r, data);
  const escopo = opts.escopo === undefined ? escopoDe(actor) : (comoEscopo(opts.escopo) ?? escopoDeSistema());
  // A06-14: o representante não reatribui o dono da linha para outra carteira.
  protegerCarteiraNaEdicao(r, data, escopo);
  try {
    const atualizado = await s.transaction(async (tx) => {
      if (r.key === 'ordens' && tx) await tx.query('SELECT id FROM ordens_fabricacao WHERE empresa_id=$1 AND id=$2 FOR UPDATE', [escopo.empresaId, id]);
      const filtroAntes = temEscopoEmpresa(r) ? { id, empresa_id: escopo.empresaId } : { id };
      const before = await s.findOneWhere(r, filtroAntes, tx);
      if (!before) throw new HttpError(404, `${r.singular} não encontrado(a).`);
      if (r.key === 'usuarios') await exigirUsuarioNoEscopo(before, escopo, tx, 'escrita');
      if (r.key === 'clientes' && idCarteiraDoEscopo(escopo) !== null) {
        if (!(await clienteNaCarteiraVigente(s, id, escopo, tx))) throw new HttpError(404, 'Cliente não encontrado(a).');
      } else {
        assertRegistroDaEmpresaParaEscrita(r, before, escopo);
      }
      if (r.key === 'lancamentos_financeiros' && (before.documento_origem_recurso === 'fin_importacoes_contabeis' || data.documento_origem_recurso === 'fin_importacoes_contabeis')) throw new HttpError(409, 'Partidas contábeis importadas são imutáveis; use uma nova escrituração de ajuste.');
      if (r.key === 'commerce_configuracoes') validarConfiguracaoFrete({ ...before, ...data } as ConfigFrete);
      if (r.key === 'commerce_configuracoes' && data.checkout_usuario_id) {
        const { responsavelCheckout } = await import('./commerce/checkout-base');
        await responsavelCheckout(escopo.empresaId, { ...before, ...data });
      }
      // CRM 3.0: depende do desfecho ATUAL da oportunidade (estágio congelado
      // depois do fechamento, motivo de perda só em perdida, data de fechamento).
      if (r.key === 'crm_oportunidades') {
        // ETAPA CONFIGURÁVEL (0057): valida a etapa/funil contra o cadastro da
        // empresa ANTES de qualquer escrita (etapa de outro tenant → 404;
        // de outro funil ou inativa → 422). Roda na mesma transação.
        await aplicarEtapaNaOportunidade(s, tx, escopo, data, before, {
          probabilidadeInformada: probabilidadeFoiInformada(body),
        });
        normalizarOportunidadeCrm(data, before);
        if (data.status === 'perdida' && !(data.motivo_perda_id ?? before.motivo_perda_id)) {
          throw new HttpError(400, 'Informe o motivo da perda.', { motivo_perda_id: 'Obrigatório quando o status é perdida.' });
        }
      }
      await validarReferenciasDaEmpresa(r, data, escopo, (alvo, alvoId, empresaId, t) => s.findOneWhere(alvo, { id: alvoId, empresa_id: empresaId }, t), tx);
      const clienteReferenciado = data.cliente_id === undefined ? before.cliente_id : data.cliente_id;
      if (escopo.carteira != null && clienteReferenciado !== undefined && clienteReferenciado !== null && clienteReferenciado !== '') {
        if (!(await clienteNaCarteiraVigente(s, Number(clienteReferenciado), escopo, tx))) throw new HttpError(404, 'Cliente não encontrado nesta empresa.');
      }
      if (r.key === 'locais') await validarEnderecoWms(s, escopo.empresaId, data, before, tx);
      if (r.key === 'lotes') await validarLote(s, escopo.empresaId, data, before, tx);
      if (r.key === 'ordens' && data.terceiro_id !== undefined && Number(data.terceiro_id || 0) !== Number(before.terceiro_id || 0)) {
        const eventosCustodia = getResource('terceirizacao_eventos');
        if (eventosCustodia && await s.countWhere(eventosCustodia, { empresa_id: escopo.empresaId, ordem_id: id }, tx) > 0) {
          throw new HttpError(409, 'O terceiro da OP não pode ser trocado após o registro de eventos de custódia; encerre e crie outra OP.');
        }
      }
      if (r.key === 'cotacoes_compra' && before.requisicao_estado) throw new HttpError(409, 'Requisição enviada é imutável; use o fluxo de aprovação.');
      await validarRegrasComerciais(r, data, before, s, escopo, tx);

      if (r.key === 'usuarios') await prepareUserPayload(data, before, actor, tx, escopo);
      if (r.key === 'catalogos') await prepareCatalogosPayload(data, before, actor);
      if (r.key === 'politicas_comerciais') prepararPoliticaComercial(data, before);
      if (r.key === 'crm_atividades') normalizarAtividadeCrm(data, before);
      if (r.key === 'estoques') {
        const localAnteriorId = before.local_id === null || before.local_id === undefined ? null : Number(before.local_id);
        const localIdInformado = data.local_id !== undefined && data.local_id !== null && data.local_id !== '';
        const nomeInformado = data.local !== undefined && data.local !== null && data.local !== '' ? String(data.local).trim() : null;
        if (localAnteriorId === null) {
          // Não converter saldo histórico sem vínculo por uma associação baseada em nome.
          if (localIdInformado || (nomeInformado !== null && nomeInformado !== String(before.local || ''))) {
            throw new HttpError(409, 'Este saldo histórico não possui vínculo canônico de local. Atribua-o por um procedimento administrativo explícito antes de alterar o local.');
          }
          if (data.quantidade !== undefined && Number(data.quantidade) !== Number(before.quantidade)) {
            throw new HttpError(409, 'Não é possível ajustar um saldo sem local canônico. Corrija o vínculo do local antes de lançar a movimentação.');
          }
          if (nomeInformado === null) data.local = String(before.local || '');
          data.local_id = null;
        } else {
          if (localIdInformado && Number(data.local_id) !== localAnteriorId) throw new HttpError(409, 'A localização de um saldo existente não pode ser trocada diretamente; use uma movimentação entre locais.');
          if (nomeInformado !== null && nomeInformado !== String(before.local || '')) throw new HttpError(409, 'A localização de um saldo existente não pode ser trocada por nome.');
          data.local_id = localAnteriorId;
          data.local = String(before.local || '');
          await resolveLocal(data, tx, escopo);
          if (String(data.local) !== String(before.local || '')) throw new HttpError(409, 'O vínculo canônico e o nome histórico do local estão inconsistentes. Revise os dados antes de alterar o saldo.');
        }
        const produtoId = Number(data.produto_id ?? before.produto_id);
        const tamanhoRaw = data.tamanho_id === undefined ? before.tamanho_id : data.tamanho_id;
        await validarTamanhoNaGrade(produtoId, tamanhoRaw === null || tamanhoRaw === undefined || tamanhoRaw === '' ? null : Number(tamanhoRaw), tx, escopo);
        await ensureUniqueStock(data, before, tx, escopo);
        await garantirSaldoNaoNegativo(data, before);
      }
      if (r.key === 'movimentacoes') throw new HttpError(405, 'Movimentações são imutáveis. Faça o lançamento inverso.');
      if (r.key === 'movimentacoes_insumos') throw new HttpError(405, 'Movimentações de insumos são imutáveis. Faça o lançamento inverso.');
      if (r.key === 'insumos') {
        // O CUSTO MÉDIO do insumo é DADO CALCULADO: quem o forma é o recebimento
        // de compras (custoRecebimento.ts — custo médio ponderado). Sem histórico
        // de movimentação ele ainda é a REFERÊNCIA INICIAL do cadastro e
        // permanece editável (importação/ajuste do cadastro nascente). A partir
        // da PRIMEIRA movimentação, o valor é formado pela compra e um PUT que o
        // altere é recusado: a autoridade é o fluxo de compras, nunca o
        // formulário. As escritas internas de custo usam o store (`s.update`),
        // não este caminho — a formação do custo pelas compras segue intacta.
        const custoMudou = data.custo_medio !== undefined && Number(data.custo_medio) !== Number(before.custo_medio ?? 0);
        if (custoMudou) {
          const movs = getResource('movimentacoes_insumos');
          const empresaDoRegistro = Number(before.empresa_id ?? escopo.empresaId);
          const jaMovimentado = movs ? (await s.countWhere(movs, { insumo_id: id, empresa_id: empresaDoRegistro }, tx)) > 0 : false;
          if (jaMovimentado) {
            throw new HttpError(
              409,
              'O custo médio é calculado pelo recebimento de compras e não pode ser editado manualmente. Registre uma compra/entrada para atualizá-lo.',
              { custo_medio: 'Dado calculado — atualizado pelo recebimento de compras' }
            );
          }
        }
      }
      if (r.key === 'inventarios') await validarUpdateInventario(data, before);
      // Idem criação: editar à mão criaria uma NF-e "emitida" que não existe.
      if (r.key === 'vendas') {
        for (const k of ['nfe_status', 'nfe_numero', 'nfe_emitida_em', 'nfe_provider']) delete data[k];
        // E4.2.1: se o texto `local_saida` mudar, o ID canônico é zerado e o faturamento
        // passa a usar o texto digitado. O ID em si não é editável: `local_saida_id` é
        // readonly/form:false no recurso e writableFields() o remove do payload.
        if (data.local_saida !== undefined && String(data.local_saida ?? '').trim() !== String(before.local_saida ?? '').trim()) {
          data.local_saida_id = null;
        }
        // Fase 3B: ao tentar faturar acima da alçada, encaminha para a fila em
        // vez de confiar no cliente ou simplesmente perder o trabalho digitado.
        if (['faturada', 'entregue'].includes(String(data.status || '')) && !podeComercial(actor, 'aprovar')) {
          const total = Number(before.total || 0);
          const desconto = Number(data.desconto ?? before.desconto ?? 0);
          const descontoPct = total > 0 ? (desconto / (total + desconto)) * 100 : 0;
          const limiteValor = actor.venda_sem_aprovacao_ate == null ? (actor.perfil === 'gerente' ? Infinity : 0) : Number(actor.venda_sem_aprovacao_ate);
          const limiteDesconto = actor.desconto_max_pct == null ? (actor.perfil === 'gerente' ? 100 : 0) : Number(actor.desconto_max_pct);
          if (total > limiteValor || descontoPct > limiteDesconto) {
            data.status = 'pendente_aprovacao';
            data.observacoes = [String(data.observacoes ?? before.observacoes ?? '').trim(), `Aguardando aprovação: alçada de ${actor.name} excedida.`].filter(Boolean).join('\n');
          }
        }
      }
      let renomeouLocal = false;
      if (r.key === 'locais') {
        await validarNomeLocalSemColisaoCaixa(data, before, tx, escopo);
        renomeouLocal = await validarRenomeLocal(data, before, actor, tx, escopo);
        await ensureLocalPadraoUnico(data, before, tx, escopo);
      }
      if (r.key === 'estoque_insumos') {
        // Único campo editável diretamente: estoque mínimo.
        const extra = Object.keys(data).filter((k) => k !== 'estoque_min' && k !== 'atualizado_em');
        if (extra.length) {
          throw new HttpError(400, 'O saldo do insumo só muda por movimentações (compra, ajuste ou consumo de OP). Apenas o estoque mínimo pode ser editado aqui.', { quantidade: 'Use uma movimentação de insumo' });
        }
      }
      if (r.key === 'compras') {
        if (data.status !== undefined && String(data.status) !== String(before.status) && data.status !== 'cancelado')
          throw new HttpError(409, 'Use as operações de aprovação e recebimento; o status não pode ser alterado diretamente.');
        if (String(before.status) !== 'pendente') {
          const iguais = (a: unknown, b: unknown) => {
            if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) return true;
            if (a instanceof Date) a = a.toISOString().slice(0, 10);
            if (b instanceof Date) b = b.toISOString().slice(0, 10);
            if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
            if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
            return String(a) === String(b);
          };
          const imutaveis = ['fornecedor_id', 'data', 'frete', 'local_entrada', 'condicao_pagamento', 'fin_conta_id', 'fin_forma_pagamento', 'fin_vencimento', 'fin_parcelas', 'fin_parcelas_detalhes'];
          if (imutaveis.some((key) => data[key] !== undefined && !iguais(data[key], before[key])))
            throw new HttpError(409, 'As condições aprovadas não podem ser alteradas. Cancele e crie outra compra para nova aprovação.');
        }
        if (data.fornecedor_id !== undefined && Number(data.fornecedor_id) !== Number(before.fornecedor_id))
          await validarFornecedorParaNovoPedido(s, data.fornecedor_id ? Number(data.fornecedor_id) : null, escopo.empresaId, tx);
      }
      if (r.key === 'ordens' && before.reservas_componentes && before.status !== 'planejada' &&
          ['produto_id', 'tipo', 'tamanho_id', 'quantidade'].some((k) => data[k] !== undefined && String(data[k]) !== String(before[k])))
        throw new HttpError(409, 'Retorne a OP para planejada antes de alterar o plano reservado.');
      if (r.key === 'ordens') await validarOrdemPayload(data, before);
      if (r.key === 'clientes') await validarRegrasCliente(data, before, Number(before.empresa_id ?? escopo.empresaId), { body, tx });
      if (r.key === 'representantes') await validarRegrasRepresentante(s, data, before, Number(before.empresa_id ?? escopo.empresaId), { body, tx });
      // Lançamento: edição de valor/taxa recalcula o líquido
      if (r.key === 'lancamentos_financeiros') hookTaxaLancamento(data, before);
      if (r.key === 'lancamentos_financeiros') await validarClassificacaoLancamento({ ...before, ...data }, escopo.empresaId, tx);
      if (r.key === 'categorias_financeiras') await validarCategoriaPai(r, data, before, tx);
      if (r.key === 'plano_contas') await validarContaContabil(data, before, escopo.empresaId, tx);
      if (r.key === 'transferencias_financeiras') {
        const origem = Number(data.conta_origem_id ?? before.conta_origem_id ?? 0);
        const destino = Number(data.conta_destino_id ?? before.conta_destino_id ?? 0);
        if (origem && destino && origem === destino) {
          throw new HttpError(400, 'Origem e destino precisam ser contas diferentes.', { conta_destino_id: 'Escolha outra conta' });
        }
      }

      const gradeTamanhos = r.key === 'grades' && data.tamanhos !== undefined ? ((data.tamanhos as number[]) || []) : null;
      if (gradeTamanhos) delete data.tamanhos;

      const changes = diff(before, data);
      const mudouGrade = gradeTamanhos !== null;
      if (!Object.keys(changes).length && !mudouGrade) return (await s.get(r, id, tx))!;

      const row = await s.update(r, id, data, tx);
      if (!row) throw new HttpError(404, `${r.singular} não encontrado(a).`);
      if (mudouGrade) await syncGradeTamanhos(id, gradeTamanhos, tx);

      // CRM 3.0 — HISTÓRICO DE ESTÁGIO: toda mudança de etapa (ou de desfecho)
      // da oportunidade entra na trilha do funil, na mesma transação.
      if (r.key === 'crm_oportunidades' && (changes.etapa || changes.etapa_id || changes.status)) {
        const etapaMudou = String(row.etapa ?? '') !== String(before.etapa ?? '');
        const statusMudou = String(row.status ?? '') !== String(before.status ?? '');
        if (etapaMudou || statusMudou) {
          await registrarHistoricoEstagio(s, tx, {
            empresaId: Number(before.empresa_id ?? escopo.empresaId),
            oportunidadeId: id,
            estagioAnterior: before.etapa ? String(before.etapa) : null,
            estagioAnteriorId: before.etapa_id === null || before.etapa_id === undefined ? null : Number(before.etapa_id),
            estagioNovo: String(row.etapa ?? ''),
            estagioNovoId: row.etapa_id === null || row.etapa_id === undefined ? null : Number(row.etapa_id),
            funilId: row.funil_id === null || row.funil_id === undefined ? (before.funil_id ?? null) : Number(row.funil_id),
            statusAnterior: before.status ? String(before.status) : null,
            statusNovo: row.status ? String(row.status) : null,
            usuarioId: actor.id ?? null,
            usuarioNome: actor.name ?? null,
            observacao: statusMudou && !etapaMudou ? `Desfecho alterado para ${row.status}` : null,
          });
        }
      }
      // CRM 3.0 — LEAD SCORING: recalculado a cada gravação do lead (regras
      // explicáveis; o motivo fica gravado junto do número).
      if (r.key === 'crm_leads') {
        await recalcularScoreDoLead(s, tx, id, Number(before.empresa_id ?? escopo.empresaId), row);
      }

      // CRM 9.2 — ciclo de vida: troca de responsável, reagendamento, conclusão
      // e cancelamento geram notificação INTERNA (na mesma transação).
      if (r.key === 'crm_atividades') {
        await notificarAtividadeAtualizada(before, row, tx);
      }

      // Usuários: desativação/reativação/troca de perfil têm efeitos de segurança.
      if (r.key === 'usuarios') {
        await aplicarEfeitosUsuario(before, row, data, actor, tx);
      }

      if (r.key === 'locais') {
        await garantirLocalPadrao(tx, escopo);
        // Local renomeado: propaga o novo nome para saldos, movimentações,
        // inventários e vendas que guardavam o nome antigo como texto.
        if (renomeouLocal) await propagarRenomeLocal(before, String(data.nome), tx);
      }

      // Estoque: alteração manual de quantidade vira movimentação de ajuste
      if (r.key === 'estoques' && changes.quantidade) {
        const delta = Number(row.quantidade) - Number(before.quantidade);
        if (delta !== 0) {
          await s.insert(getResource('movimentacoes')!, { empresa_id: escopo.empresaId, tipo: 'ajuste', produto_id: row.produto_id, tamanho_id: row.tamanho_id, local: row.local, local_id: row.local_id ?? null, quantidade: delta, motivo: 'Ajuste manual pelo Estoque Físico', usuario_id: actor.id || null }, tx);
        }
      }
      // Ordem concluída/reaberta: entrada/estorno no estoque + consumo de insumos
      if (r.key === 'ordens' && changes.status) {
        const full = (await s.get(r, id, tx)) ?? row;
        await aplicarRegrasOrdem(before, full, data, { id: actor.id || null, name: actor.name, perfil: actor.perfil }, tx, escopo, opts);
      }
      // Ficha técnica: recalcula custo/preço sugerido (mão de obra, indiretos, margem)
      if (r.key === 'fichas' && (changes.mao_obra || changes.custos_indiretos || changes.margem_pct || changes.produto_id)) {
        await recalcularFichaValores(id, tx, escopo);
      }
      // Vendas/Compras: faturamento/baixa de estoque, recebimento/custo médio e estornos
      if (r.key === 'vendas' || r.key === 'compras') {
        const full = (await s.get(r, id, tx)) ?? row;
        await aplicarRegrasPedido(r.key === 'vendas' ? 'venda' : 'compra', before, full, data, { id: actor.id || null, name: actor.name }, tx, escopo);
        await (r.key === 'vendas' ? syncLancamentoVenda : syncLancamentoCompra)(before, full, data, { id: actor.id || null, name: actor.name }, tx);
      }
      // Aporte confirmado/estornado → lançamento financeiro automático
      if (r.key === 'aportes' && (changes.status || changes.valor || changes.investidor_id || changes.conta_id || changes.forma_pagamento || changes.data)) {
        const full = (await s.get(r, id, tx)) ?? row;
        await syncAporte(before, full, actor, tx);
      }
      // Transferência editada/cancelada → atualiza o par espelho no livro-caixa
      if (r.key === 'transferencias_financeiras') {
        const full = (await s.get(r, id, tx)) ?? row;
        await syncTransferencia(before, full, actor, tx);
      }

      const campos = Object.keys(changes).join(', ');
      const descricao =
        r.key === 'locais' && renomeouLocal
          ? `${r.singular} "${String(before.nome)}" renomeado para "${String(data.nome)}" (saldos, movimentações, inventários e vendas atualizados com o novo nome)`
          : `${r.singular} ${labelOf(r, row)} alterado(a) (${campos})`;
      await audit(tx, actor, 'editar', r, id, descricao, changes, before);
      const final = (await s.get(r, id, tx)) ?? row;
      await attachGradeTamanhos(r, [final], tx);
      return final;
    }, { isolation: opts.isolation || (r.key === 'ordens' || r.key === 'estoques' || r.key === 'estoque_insumos' ? 'serializable' : undefined) });
    // A06-14: pós-commit, o vínculo representante ↔ usuário entra em vigor no
    // cache de carteira (a transação já confirmou).
    if (r.key === 'representantes' && 'usuario_id' in data) invalidarCacheCarteira();
    return atualizado;
  } catch (e) {
    throw toHttpError(e, r);
  }
}

/** Empresa padrão do sistema (BROBOND): criada pelo schema, insubstituível. */
const EMPRESA_PADRAO_ID = 1;

/**
 * Primeiro domínio com dados da empresa — para a mensagem de recusa dizer QUAL
 * vínculo existe, em vez de "está em uso" genérico. A varredura para no primeiro
 * acerto; empresa nova (o caso comum de exclusão) percorre os recursos e não
 * encontra nada.
 */
async function primeiroDominioDaEmpresa(id: number, tx?: Tx): Promise<{ label: string; total: number } | null> {
  const s = getStore();
  for (const r of Object.values(RESOURCES)) {
    if (!r.empresa || r.key === 'empresas') continue;
    const total = await s.countWhere(r, { empresa_id: id }, tx);
    if (total > 0) return { label: r.label, total };
  }
  return null;
}

/**
 * DIAGNÓSTICO DE DEPENDÊNCIAS — camada pública e reutilizável.
 *
 * Responde, para QUALQUER recurso: quem aponta para este registro, quantos
 * são, quais ids, de que módulo, se o vínculo é de composição/histórico/
 * operacional/auditoria e se ele impede a exclusão.
 *
 * Somente leitura. O registro-alvo é lido DENTRO do escopo do ator (404 para
 * outra empresa) e cada contagem é recortada pela empresa do registro.
 */
export async function diagnosticarDependencias(
  r: Resource,
  id: number,
  escopoOpt?: EscopoOuAtor,
  tx?: Tx
): Promise<DiagnosticoDependencias> {
  const s = getStore();
  const escopo = escopoOpt === undefined ? escopoDeSistema() : (comoEscopo(escopoOpt) ?? escopoDeSistema());
  const filtro = temEscopoEmpresa(r) ? { id, empresa_id: escopo.empresaId } : { id };
  const row = await s.findOneWhere(r, filtro, tx);
  if (!row) throw new HttpError(404, `${r.singular} não encontrado(a).`);
  const empresaId = Number(row.empresa_id ?? escopo.empresaId);
  const relacoes = await s.dependenciasDe(r, id, empresaId, tx);
  return montarDiagnostico(r, row, relacoes, { origem: s.kind === 'postgres' ? 'postgresql' : 'memoria', empresaId });
}

/** Diagnóstico que nunca lança — usado no tratamento de erro do DELETE. */
async function diagnosticarSemFalhar(r: Resource, id: number, escopo: EscopoEmpresa): Promise<DiagnosticoDependencias | null> {
  try {
    return await diagnosticarDependencias(r, id, escopo);
  } catch {
    return null;
  }
}

export async function deleteRecord(r: Resource, id: number, actor: Actor, escopoOpt?: EscopoOuAtor): Promise<void> {
  const s = getStore();
  const escopo = escopoOpt === undefined ? escopoDe(actor) : (comoEscopo(escopoOpt) ?? escopoDeSistema());
  try {
    await s.transaction(async (tx) => {
      if (r.key === 'ordens' && tx) await tx.query('SELECT id FROM ordens_fabricacao WHERE empresa_id=$1 AND id=$2 FOR UPDATE', [escopo.empresaId, id]);
      const filtroAntes = temEscopoEmpresa(r) ? { id, empresa_id: escopo.empresaId } : { id };
      const before = await s.findOneWhere(r, filtroAntes, tx);
      if (!before) throw new HttpError(404, `${r.singular} não encontrado(a).`);
      if (r.key === 'usuarios') await exigirUsuarioNoEscopo(before, escopo, tx, 'escrita');
      if (r.key === 'clientes' && idCarteiraDoEscopo(escopo) !== null) {
        if (!(await clienteNaCarteiraVigente(s, id, escopo, tx))) throw new HttpError(404, 'Cliente não encontrado(a).');
      } else {
        assertRegistroDaEmpresaParaEscrita(r, before, escopo);
      }
      if (r.key === 'lancamentos_financeiros' && before.documento_origem_recurso === 'fin_importacoes_contabeis') throw new HttpError(409, 'Partidas contábeis importadas não podem ser excluídas; use uma nova escrituração de ajuste.');

      if (r.key === 'usuarios') {
        if (Number(before.id) === Number(actor.id)) throw new HttpError(400, 'Você não pode excluir o seu próprio usuário.');
        await ensureNotLastAdmin(before, { ativo: false, perfil: 'x' }, tx, escopo);
        // Conta que já foi usada não é apagada: a trilha de auditoria precisa
        // dela. Desative em vez de excluir. Só contas virgens — que nunca
        // acessaram, nunca agiram no sistema e nunca tiveram senha definida
        // (convite pendente, ex.: cadastro duplicado por engano) — podem ser
        // excluídas. Os eventos de criação/convite permanecem na trilha.
        const temLogin = !!before.ultimo_login;
        const teveSenha = !!before.senha_definida_em;
        const eventosProprios = await s.countWhere(getResource('auditoria')!, { usuario_id: Number(before.id) }, tx);
        if (temLogin || teveSenha || eventosProprios > 0) {
          const detalhe = temLogin ? ', com acessos registrados' : teveSenha ? ', com credenciais emitidas' : '';
          throw new HttpError(
            409,
            `“${String(before.nome || before.email)}” já tem histórico no sistema (${eventosProprios} evento(s) próprio(s)${detalhe}) e não pode ser excluído(a) — a trilha de auditoria depende deste registro. Desative a conta em vez disso.`
          );
        }
      }
      let usoLocal: UsoLocal | null = null;
      if (r.key === 'locais') {
        if (await s.countWhere(r, { empresa_id: escopo.empresaId, local_pai_id: id }, tx)) throw new HttpError(409, 'Local possui endereços dependentes; remova os vínculos antes de excluir.');
        // A decisão é do administrador: o local pode ser excluído mesmo que o
        // sistema o use (saldos, movimentações, inventários) — o histórico não é
        // apagado, apenas o vínculo (FK) e o registro do cadastro. Gerente só
        // pode excluir local sem uso e que não seja o último local ativo.
        usoLocal = await usoDoLocal(before, tx);
        const ativos = await s.list(r, { page: 1, pageSize: 1000, filter: { ativo: true } }, tx);
        const ehUltimoAtivo = ativos.rows.length <= 1 && Number(ativos.rows[0]?.id) === Number(before.id);
        if ((usoLocal.emUso || ehUltimoAtivo) && actor.perfil !== 'admin') {
          throw new HttpError(
            403,
            usoLocal.emUso
              ? `O local "${String(before.nome)}" está em uso (${usoLocal.saldos} saldo(s), ${usoLocal.movimentacoes} movimentação(ões), ${usoLocal.inventarios} inventário(s)). Excluí-lo é uma decisão do administrador.`
              : 'Este é o único local ativo. Excluí-lo é uma decisão do administrador.'
          );
        }
        // Desfaz os vínculos de chave estrangeira: saldos, movimentações e
        // inventários continuam com o nome do local como histórico em texto.
        await desvincularLocal(before, tx);
      }
      if (r.key === 'empresas') {
        // ERP-07 — GUARDAS DE EXCLUSÃO. Uma empresa não é um cadastro comum:
        // apagá-la levaria junto (ou deixaria órfão) todo o histórico que
        // aponta para ela por `empresa_id` (72 tabelas). Aqui as regras que
        // valem nos DOIS modos (memória e PostgreSQL):
        //   1) a empresa padrão (id 1 — BROBOND) nunca é excluída: é o alvo do
        //      motor analítico, das vendas multicanal e do provisionamento;
        //   2) empresa com usuários ou concessões de acesso não é excluída —
        //      primeiro se movem as pessoas (a FK `usuario_empresas` levaria a
        //      concessão junto, em silêncio).
        // Empresa com DADOS operacionais: em PostgreSQL a própria FK responde
        // (23503 → 409 "está em uso... desative"); no modo demonstração, sem
        // FKs, a varredura abaixo cobre o mesmo caso.
        if (Number(before.id) === EMPRESA_PADRAO_ID) {
          throw new HttpError(
            409,
            'A BROBOND (empresa padrão, id 1) não pode ser excluída: o motor analítico (Meu Negócio), as vendas multicanal e o provisionamento de local apontam para ela. Se ela não deve mais operar, desative-a.'
          );
        }
        // `usuario_empresas` é o vínculo canônico (o mesmo que o login revalida a
        // cada requisição); `usuarios.empresa_id` não faz parte do contrato do
        // recurso e, em PostgreSQL, a própria FK segura o caso.
        const concessoes = await s.countWhere(getResource('usuario_empresas')!, { empresa_id: id }, tx);
        if (concessoes > 0) {
          throw new HttpError(
            409,
            `A empresa "${String(before.nome)}" tem ${concessoes} usuário(s) com acesso concedido a ela. Revogue esses acessos (ou mova as pessoas para outra empresa) antes de excluí-la — ou apenas desative a empresa.`
          );
        }
        const dominio = await primeiroDominioDaEmpresa(id, tx);
        if (dominio) {
          throw new HttpError(
            409,
            `A empresa "${String(before.nome)}" tem registros de ${dominio.label} (${dominio.total}) vinculados a ela. Excluir apagaria vínculos do histórico — desative a empresa em vez de excluí-la.`
          );
        }
      }
      if (r.key === 'ordens' && before.status === 'concluida') {
        throw new HttpError(409, 'Ordem concluída já deu entrada no estoque. Reabra ou cancele em vez de excluir.');
      }
      // Integridade do histórico financeiro: cadastros em uso se desativam,
      // não se excluem (a trilha de auditoria e o saldo dependem deles).
      if (r.key === 'contas_financeiras') {
        const emUso =
          (await s.countWhere(getResource('lancamentos_financeiros')!, { conta_id: id }, tx)) +
          (await s.countWhere(getResource('transferencias_financeiras')!, { conta_origem_id: id }, tx)) +
          (await s.countWhere(getResource('transferencias_financeiras')!, { conta_destino_id: id }, tx)) +
          (await s.countWhere(getResource('recorrencias_financeiras')!, { conta_id: id }, tx)) +
          (await s.countWhere(getResource('aportes')!, { conta_id: id }, tx)) +
          (await s.countWhere(getResource('vendas')!, { fin_conta_id: id }, tx)) +
          (await s.countWhere(getResource('compras')!, { fin_conta_id: id }, tx));
        if (emUso > 0) {
          throw new HttpError(409, `A conta "${String(before.nome)}" está em uso por ${emUso} registro(s) de lançamentos, transferências, vendas/compras, aportes ou recorrências. Desative-a em vez de excluir — o histórico financeiro depende dela.`);
        }
      }
      if (r.key === 'categorias_financeiras') {
        const filhas = await s.countWhere(r, { pai_id: id }, tx);
        const emUso =
          (await s.countWhere(getResource('lancamentos_financeiros')!, { categoria_id: id }, tx)) +
          (await s.countWhere(getResource('recorrencias_financeiras')!, { categoria_id: id }, tx));
        if (filhas > 0 || emUso > 0) {
          const motivo = filhas > 0 ? `${filhas} subcategoria(s)` : `${emUso} lançamento(s)/recorrência(s)`;
          throw new HttpError(409, `A categoria "${String(before.nome)}" está em uso por ${motivo}. Desative-a em vez de excluir — o histórico financeiro depende dela.`);
        }
      }
      if (r.key === 'centros_custo') {
        const emUso =
          (await s.countWhere(getResource('lancamentos_financeiros')!, { centro_custo_id: id }, tx)) +
          (await s.countWhere(getResource('recorrencias_financeiras')!, { centro_custo_id: id }, tx));
        if (emUso > 0) {
          throw new HttpError(409, `O centro de custo "${String(before.nome)}" está em uso por ${emUso} lançamento(s)/recorrência(s). Desative-o em vez de excluir.`);
        }
      }
      if (r.key === 'plano_contas') {
        const filhas = await s.countWhere(r, { empresa_id: escopo.empresaId, pai_id: id }, tx);
        const emUso = await s.countWhere(getResource('lancamentos_financeiros')!, { conta_contabil_id: id }, tx);
        if (filhas > 0 || emUso > 0) {
          const motivo = filhas > 0 ? `${filhas} conta(s) filha(s)` : `${emUso} lançamento(s) classificado(s)`;
          throw new HttpError(409, `A conta "${String(before.codigo)} ${String(before.nome)}" está em uso por ${motivo}. Desative-a em vez de excluir — a estrutura e o histórico contábil dependem dela.`);
        }
      }
      if (r.key === 'transferencias_financeiras' && String(before.status) !== 'cancelado') {
        throw new HttpError(409, 'Transferência confirmada já movimentou as contas. Cancele-a (o par é estornado preservando o histórico) em vez de excluir.');
      }
      if (r.key === 'vendas' && ['faturada', 'entregue'].includes(String(before.status))) {
        throw new HttpError(409, 'Pedido faturado já baixou o estoque. Cancele o pedido (estorna automaticamente) em vez de excluí-lo.');
      }
      if (r.key === 'compras' && before.status === 'recebido') {
        throw new HttpError(409, 'Compra recebida já deu entrada nos insumos. Cancele a compra (estorna automaticamente) em vez de excluí-la.');
      }
      // HISTÓRICO PROTEGIDO: em vendas/compras parte das relações é
      // CASCADE/SET NULL no banco — sozinha, a FK apagaria ou desligaria a
      // trilha em silêncio. A checagem roda DEPOIS dos desvínculos próprios do
      // recurso (locais) e ANTES de remover as composições, para o diagnóstico
      // enxergar o registro completo. Bloqueado = nada é gravado nem apagado.
      if (temHistoricoProtegido(r)) {
        const empresaId = Number(before.empresa_id ?? escopo.empresaId);
        const relacoes = await s.dependenciasDe(r, id, empresaId, tx);
        const diag = montarDiagnostico(r, before, relacoes, {
          origem: s.kind === 'postgres' ? 'postgresql' : 'memoria',
          empresaId,
        });
        if (diag.bloqueado) throw erroDependencias(diag);
      }
      // Remove os itens do pedido junto (no Postgres o ON DELETE CASCADE faz;
      // aqui garantimos o mesmo comportamento no modo demonstração).
      const filhos: { r: Resource; col: string }[] = [];
      if (r.key === 'vendas' || r.key === 'compras') {
        filhos.push({ r: getResource(r.key === 'vendas' ? 'itens_venda' : 'itens_compra')!, col: r.key === 'vendas' ? 'venda_id' : 'compra_id' });
      }
      if (r.key === 'ordens') filhos.push({ r: getResource('itens_ordem')!, col: 'ordem_id' });
      if (r.key === 'fichas') filhos.push({ r: getResource('itens_ficha_tecnica')!, col: 'ficha_id' });
      // ERP 3.0 — COMPOSIÇÕES dos documentos das migrations 0051..0056.
      // São partes do PRÓPRIO registro (não histórico de outro domínio): sem
      // esta remoção prévia, a FK NO ACTION faria a trilha recém-criada
      // impedir a exclusão do registro que a originou — por exemplo, o
      // histórico de estágio bloquearia excluir uma oportunidade criada por
      // engano. O padrão é o mesmo de `itens_venda`/`itens_ordem`.
      if (r.key === 'crm_oportunidades') filhos.push({ r: getResource('crm_estagio_historico')!, col: 'oportunidade_id' });
      if (r.key === 'estoque_transferencias') {
        filhos.push({ r: getResource('estoque_transferencia_itens')!, col: 'transferencia_id' });
        filhos.push({ r: getResource('estoque_transferencia_eventos')!, col: 'transferencia_id' });
      }
      if (r.key === 'fornecedores') {
        filhos.push({ r: getResource('fornecedor_documentos')!, col: 'fornecedor_id' });
        filhos.push({ r: getResource('fornecedor_homologacao_eventos')!, col: 'fornecedor_id' });
      }
      if (r.key === 'fiscal_obrigacoes') filhos.push({ r: getResource('fiscal_obrigacao_entregas')!, col: 'obrigacao_id' });
      for (const filho of filhos) {
        const itens = await s.list(filho.r, { page: 1, pageSize: 1000, filter: { [filho.col]: id } }, tx);
        for (const it of itens.rows) await s.remove(filho.r, Number(it.id), tx);
      }
      if (r.key === 'estoques' && Number(before.quantidade) !== 0) {
        throw new HttpError(409, 'Só é possível excluir saldos zerados. Lance uma saída/ajuste antes.');
      }
      if (r.key === 'grades') {
        // Grade em uso por categoria ou produto NÃO é excluída — e a recusa vem
        // com o DIAGNÓSTICO padrão do ERP (módulos, quantidades, ids, orientação),
        // o mesmo payload de cores/categorias: a tela abre o "Ver vínculos" e
        // oferece desativar em vez de forçar o DELETE. Nada de FK removida, nada
        // de CASCADE para contornar: `produtos.grade_id` e `categorias.grade_id`
        // continuam sendo a proteção final no banco.
        const empresaId = Number(before.empresa_id ?? escopo.empresaId);
        const relacoes = await s.dependenciasDe(r, id, empresaId, tx);
        const diag = montarDiagnostico(r, before, relacoes, {
          origem: s.kind === 'postgres' ? 'postgresql' : 'memoria',
          empresaId,
        });
        if (diag.bloqueado) throw erroDependencias(diag);
        // Remove os tamanhos da grade (no Postgres o ON DELETE CASCADE já faz;
        // aqui garantimos o mesmo no modo demonstração).
        const itensGrade = await s.list(RESOURCES.grade_tamanhos, { page: 1, pageSize: 1000, filter: { grade_id: id } }, tx);
        for (const it of itensGrade.rows) await s.remove(RESOURCES.grade_tamanhos, Number(it.id), tx);
      }

      await removeAllFiles(r, id, tx);
      const ok = await s.remove(r, id, tx);
      if (!ok) throw new HttpError(404, `${r.singular} não encontrado(a).`);
      if (r.key === 'locais') await garantirLocalPadrao(tx, escopo);
      const detalheUso =
        usoLocal?.emUso
          ? ` — em uso na exclusão: ${usoLocal.saldos} saldo(s), ${usoLocal.movimentacoes} movimentação(ões), ${usoLocal.inventarios} inventário(s) (histórico preservado com o nome do local)`
          : '';
      await audit(tx, actor, 'excluir', r, id, `${r.singular} ${labelOf(r, before)} excluído(a)${detalheUso}`, sanitize(before), before);
    });
  } catch (e) {
    // A FK continua sendo a proteção final: se o banco recusou o DELETE
    // (23503) — ou uma regra de consistência quebraria com o SET NULL (23514)
    // —, explicamos QUAIS vínculos existem em vez de devolver "em uso".
    // A transação já sofreu rollback: nada foi apagado.
    if (!(e instanceof HttpError)) {
      const codigo = String((e as { code?: string } | null)?.code ?? '');
      if (codigo === '23503' || codigo === '23514') {
        const diag = await diagnosticarSemFalhar(r, id, escopo);
        if (diag?.bloqueado) throw erroDependencias(diag);
      }
    }
    throw toHttpError(e, r);
  }
}

// ----------------------------------------------------------------------------
// Regras específicas
// ----------------------------------------------------------------------------
function sanitize(row: Row | Payload): Row {
  const out: Row = { ...row };
  delete out.senha;
  delete out.senha_hash;
  delete out.mfa_secret;
  delete out.convite_token_hash;
  delete out.reset_token_hash;
  return out;
}

/** Fraquezas de senha conhecidas (política da Fase 6). */
const SENHAS_FRACAS = ['123456', '12345678', '123456789', '1234567890', 'senha', 'senha123', 'password', 'password123', 'qwerty', 'abc123', 'brobond', 'brobond123', 'admin', 'administrador', 'lojinha', 'brasil', 'batata'];

/** Política de senha: mínimo 8, ≠ e-mail, fora da lista de senhas óbvias. */
export function validarPoliticaSenha(senha: string, email?: string): string | null {
  if (!senha) return 'Informe uma senha.';
  if (senha.length < 8) return 'A senha deve ter pelo menos 8 caracteres.';
  const lower = senha.toLowerCase();
  if (email && lower === String(email || '').trim().toLowerCase()) return 'A senha não pode ser igual ao e-mail.';
  const parteEmail = String(email || '').split('@')[0].toLowerCase();
  if (parteEmail.length >= 4 && lower.includes(parteEmail)) return 'A senha não pode conter o e-mail.';
  if (SENHAS_FRACAS.includes(lower) || /^(.)\1{6,}$/.test(lower)) return 'Escolha uma senha menos óbvia.';
  return null;
}

async function prepareUserPayload(data: Payload, before: Row | null, actor: Actor, tx: Tx | null, escopo: EscopoEmpresa) {
  const { invalidateUserCache } = await import('./auth');
  // A senha NUNCA é digitada pelo admin no cadastro/edição: novos usuários
  // recebem um convite por e-mail e o admin pode gerar senha temporária de
  // exibição única (endpoint próprio). Qualquer `senha` no payload é rejeitada.
  if (typeof data.senha === 'string' && data.senha.length > 0) {
    throw new HttpError(400, 'Senhas não são mais definidas neste formulário: convide o usuário por e-mail ou use "Gerar senha temporária" (exibição única).');
  }
  delete data.senha;

  if (!before) {
    // Rastreabilidade: quem criou a conta.
    (data as Record<string, unknown>).criado_por = actor.id || null;
    return;
  }

  if (Number(before.id) === Number(actor.id)) {
    if (data.ativo === false) throw new HttpError(400, 'Você não pode desativar o seu próprio usuário.');
    if (data.perfil && data.perfil !== 'admin') throw new HttpError(400, 'Você não pode remover o seu próprio perfil de administrador.');
  }
  await ensureNotLastAdmin(before, data, tx, escopo);
  invalidateUserCache(Number(before.id));
}

/**
 * Efeitos colaterais da edição de um usuário (via CRUD genérico):
 *   • desativação → carimba trilha (quando/por quem), derruba TODAS as sessões
 *     e invalida os tokens (bump de token_versao);
 *   • reativação → limpa trilha de desativação, bloqueio e falhas;
 *   • troca de perfil → derruba as sessões (o novo perfil passa a valer no
 *     próximo login, sem janela de permissão antiga).
 */
async function aplicarEfeitosUsuario(before: Row, row: Row, data: Payload, actor: Actor, tx: Tx): Promise<void> {
  const s = getStore();
  const r = getResource('usuarios')!;
  const { revogarTodas } = await import('./sessoes');
  const { revogarTudoDoUsuario } = await import('../../modules/operational-control/oauth/tokens');
  const { invalidateUserCache } = await import('./auth');
  const id = Number(row.id);

  const desativou = before.ativo !== false && row.ativo === false;
  const reativou = before.ativo === false && row.ativo !== false;
  const perfilMudou = data.perfil !== undefined && data.perfil !== null && String(data.perfil) !== String(before.perfil);
  const camposSeguranca = ['acesso_expira_em', 'bloqueio_manual', 'bloqueado_ate', 'trocar_senha', 'portal_representante'];
  const estadoSegurancaMudou = camposSeguranca.some((campo) => Object.prototype.hasOwnProperty.call(data, campo) && String(data[campo] ?? '') !== String(before[campo] ?? ''));

  if (desativou) {
    const patch: Record<string, unknown> = { token_versao: Number(row.token_versao || 0) + 1 };
    if (!row.desativado_em) patch.desativado_em = new Date().toISOString();
    if (!row.desativado_por) patch.desativado_por = actor.name;
    await s.update(r, id, patch, tx);
    const sessoes = await revogarTodas(id, undefined, tx);
    await revogarTudoDoUsuario(id, tx);
    await s.audit(
      {
        usuario_id: actor.id || null,
        usuario: actor.name,
        acao: 'seguranca',
        recurso: 'usuarios',
        registro_id: id,
        descricao: `${String(before.nome || before.email)} DESATIVADO por ${actor.name}${sessoes ? ` — ${sessoes} sessão(ões) encerrada(s)` : ''}`,
        dados: { sessoes_encerradas: sessoes },
        empresa_id: empresaDoAtorAudit(actor),
      },
      tx
    );
  }
  if (reativou) {
    await s.update(
      r,
      id,
      {
        desativado_por: null,
        desativado_em: null,
        desativado_motivo: null,
        bloqueado_ate: null,
        motivo_bloqueio: null,
        tentativas_falhas: 0,
        ultimo_falha_em: null,
      },
      tx
    );
    await s.audit(
      {
        usuario_id: actor.id || null,
        usuario: actor.name,
        acao: 'seguranca',
        recurso: 'usuarios',
        registro_id: id,
        descricao: `${String(before.nome || before.email)} REATIVADO por ${actor.name}`,
        empresa_id: empresaDoAtorAudit(actor),
      },
      tx
    );
  }
  if ((perfilMudou || estadoSegurancaMudou) && !desativou) {
    const atual = (await s.findOneWhere(r, { id }, tx)) ?? row;
    await s.update(r, id, { token_versao: Number(atual.token_versao || 0) + 1 }, tx);
    const sessoes = await revogarTodas(id, undefined, tx);
    await revogarTudoDoUsuario(id, tx);
    await s.audit(
      {
        usuario_id: actor.id || null,
        usuario: actor.name,
        acao: 'seguranca',
        recurso: 'usuarios',
        registro_id: id,
        descricao: `${perfilMudou ? `Perfil de ${String(before.nome || before.email)} alterado de "${String(before.perfil)}" para "${String(data.perfil)}"` : `Estado de acesso de ${String(before.nome || before.email)} alterado`} por ${actor.name} — sessões e credenciais OAuth encerradas (${sessoes} sessão(ões))`,
        dados: { perfil_anterior: before.perfil, perfil_novo: data.perfil ?? before.perfil, campos_seguranca_alterados: camposSeguranca.filter((campo) => Object.prototype.hasOwnProperty.call(data, campo)), sessoes_encerradas: sessoes },
        empresa_id: empresaDoAtorAudit(actor),
      },
      tx
    );
  }
  if (desativou || reativou || perfilMudou || estadoSegurancaMudou) invalidateUserCache(id);
}


function prepararPoliticaComercial(data: Payload, before: Row | null) {
  const p = { ...(before || {}), ...data };
  const escopo = String(p.escopo || 'geral');
  const exigido: Record<string, string> = { canal: 'canal', colecao: 'colecao_id', catalogo: 'catalogo_id', cliente: 'cliente_id' };
  const campo = exigido[escopo];
  if (campo && !p[campo]) throw new HttpError(400, `Informe ${campo.replace('_id', '')} para o escopo selecionado.`, { [campo]: 'Campo obrigatório neste escopo' });
  if (p.inicio_em && p.fim_em && String(p.inicio_em).slice(0, 10) > String(p.fim_em).slice(0, 10)) throw new HttpError(400, 'O início da vigência não pode ser posterior ao fim.', { fim_em: 'Data anterior ao início' });
  if (Number(p.multiplo_qtd || 1) < 1) throw new HttpError(400, 'O múltiplo deve ser ao menos 1.', { multiplo_qtd: 'Mínimo 1' });
}

async function prepareCatalogosPayload(data: Payload, before: Row | null, _actor: Actor) {
  const { hashPassword } = await import('./auth');
  const senha = typeof data.senha === 'string' ? data.senha : '';
  if (senha) {
    const erro = validarPoliticaSenha(senha, '');
    if (erro) throw new HttpError(400, `Senha do catálogo: ${erro}`, { senha: erro });
    data.senha_hash = await hashPassword(senha);
  }
  delete data.senha;
  if (!before) {
    data.token = randomBytes(12).toString('hex');
  }
}

async function ensureNotLastAdmin(before: Row, data: Payload, tx: Tx | null, escopo: EscopoEmpresa) {
  const s = getStore();
  const camposElegibilidade = ['perfil', 'ativo', 'pode_consolidar', 'bloqueio_manual', 'bloqueado_ate', 'acesso_expira_em', 'empresa_id'];
  if (Object.keys(data).some((campo) => camposElegibilidade.includes(campo))) {
    await exigirPreservarAdministradoresGlobais(s, before, data, tx ?? undefined);
  }
  const depois = { ...before, ...data };
  const losingAdmin = administradorElegivelParaContinuidade(before) && !administradorElegivelParaContinuidade(depois);
  if (!losingAdmin) return;
  const usuarios = getResource('usuarios')!;
  const admins = await s.list(usuarios, { page: 1, pageSize: 50_000 }, tx ?? undefined);
  const visiveis = await filtrarUsuariosNoEscopo(admins.rows, escopo);
  const others = visiveis.filter((u) => Number(u.id) !== Number(before.id) && administradorElegivelParaContinuidade(u));
  if (!others.length) throw new HttpError(400, 'Este é o único administrador ativo e utilizável no escopo. Cadastre outro administrador antes.');
}

/**
 * Espelha no código a constraint `estoques_quantidade_nao_negativo` (Postgres):
 * no modo demonstração não há banco para segurar, e um saldo negativo editado à
 * mão invalidaria tudo que a matriz de estoque mostra.
 */
async function garantirSaldoNaoNegativo(data: Payload, before: Row | null): Promise<void> {
  if (data.quantidade === undefined || data.quantidade === null) return;
  const qtd = Number(data.quantidade);
  if (!Number.isFinite(qtd)) return; // a validação de tipo cuida disso
  if (qtd < 0) {
    const local = String(data.local ?? before?.local ?? 'estoque');
    throw new HttpError(
      400,
      `O saldo não pode ser negativo. Para lançar uma diferença de contagem use uma Saída ou um Ajuste em "${local}".`,
      { quantidade: 'Saldo não pode ser negativo' }
    );
  }
}

export async function ensureUniqueStock(data: Payload, before: Row | null, tx: Tx, escopo: EscopoEmpresa) {
  const merged = { ...(before || {}), ...data };
  if (!merged.produto_id) return;
  const s = getStore();
  const base = {
    empresa_id: escopo.empresaId,
    produto_id: Number(merged.produto_id),
    tamanho_id: merged.tamanho_id ?? null,
  };
  const localId = merged.local_id === null || merged.local_id === undefined || merged.local_id === '' ? null : Number(merged.local_id);
  const filtroCanonico = localId === null ? null : { ...base, local_id: localId };
  const filtroLegado = { ...base, local: String(merged.local), local_id: null };
  const canonicos = filtroCanonico ? await s.countWhere(getResource('estoques')!, filtroCanonico, tx ?? undefined) : 0;
  const legados = await s.countWhere(getResource('estoques')!, filtroLegado, tx ?? undefined);
  if (canonicos + legados > 1) throw new HttpError(409, 'Há saldos históricos duplicados para este produto/tamanho/local. Nada foi alterado; corrija as duplicidades primeiro.');
  const filtroExistente = canonicos ? filtroCanonico! : filtroLegado;
  const existing = canonicos + legados ? await s.findOneWhere(getResource('estoques')!, filtroExistente, tx ?? undefined) : null;
  if (canonicos + legados === 1 && !existing) throw new HttpError(409, 'Não foi possível identificar o saldo de estoque com segurança.');
  if (existing && (!before || Number(existing.id) !== Number(before.id))) {
    throw new HttpError(409, 'Já existe saldo para este produto, tamanho e local. Edite o registro existente ou lance uma movimentação.');
  }
  if (existing && (Number(existing.local_id || 0) !== Number(localId || 0) || String(existing.local || '') !== String(merged.local || ''))) {
    throw new HttpError(409, 'O saldo possui vínculo canônico de local ausente ou inconsistente. Nada foi alterado; revise os dados antes de continuar.');
  }
}

/**
 * NOME do local provisionado para uma empresa que ainda não tem nenhum.
 * "Loja" é o mesmo nome do local de exemplo do modo demonstração: quem nunca
 * cadastrou um local passa a ter o mesmo ponto de partida em memória e em
 * PostgreSQL (antes, a memória tinha `locais.mock` e o PostgreSQL ficava sem
 * nenhum — a origem das 25 falhas do smoke contra banco novo, P0-04).
 */
export const NOME_LOCAL_PROVISIONADO = 'Loja';

/**
 * Provisiona o Local padrão de uma empresa que não tem NENHUM local (ERP-03).
 *
 * Idempotente e à prova de corrida: dois pedidos simultâneos na primeira
 * operação tentam inserir "Loja"; os índices `uq_e42_locais_empresa_nome` e
 * `uq_e42_locais_padrao_empresa` deixam passar apenas um, e quem perde a
 * corrida relê o local criado pelo outro em vez de responder erro.
 *
 * Devolve `null` quando não foi possível provisionar (aí o fluxo segue para o
 * 409 explicativo de sempre — nunca para um erro obscuro).
 */
async function provisionarLocalPadrao(empresa_id: number, tx: Tx | undefined): Promise<{ id: number; nome: string } | null> {
  const s = getStore();
  const r = getResource('locais')!;
  try {
    const criado = await s.insert(
      r,
      { empresa_id, nome: NOME_LOCAL_PROVISIONADO, tipo: 'loja', ativo: true, padrao: true },
      tx
    );
    // O `tx` é OBRIGATÓRIO aqui: sem ele o audit abre a PRÓPRIA transação
    // (`audit` → `withTransaction`), e uma segunda conexão escrevendo enquanto a
    // transação do fluxo está aberta faz o PostgreSQL SERIALIZABLE abortar a
    // operação com 40001 ("could not serialize access ... during write") — foi
    // exatamente o que aconteceu na primeira versão deste provisionamento.
    await s.audit(
      {
        usuario_id: null,
        usuario: 'sistema',
        acao: 'criar',
        recurso: 'locais',
        registro_id: Number(criado.id),
        descricao: `Local padrão "${NOME_LOCAL_PROVISIONADO}" criado automaticamente: a empresa #${empresa_id} não tinha nenhum local (ERP-03).`,
        dados: { nome: NOME_LOCAL_PROVISIONADO, tipo: 'loja', padrao: true, provisionado: true },
        empresa_id,
      },
      tx
    );
    return { id: Number(criado.id), nome: String(criado.nome) };
  } catch (e) {
    // 23505: outro pedido criou o local no meio da corrida. Relê e usa o dele.
    const erro = e as { code?: string; status?: number };
    if (erro.code === '23505' || erro.status === 409) {
      const padrao = await s.findOneWhere(r, { empresa_id, padrao: true }, tx ?? undefined);
      if (padrao) return { id: Number(padrao.id), nome: String(padrao.nome) };
    }
    return null;
  }
}

/** Nome do Local padrão da empresa ativa. Não há fallback global por nome. */
export async function getDefaultLocal(tx: Tx | undefined, escopo: EscopoEmpresa): Promise<string> {
  const info = await getDefaultLocalInfo(tx, escopo);
  if (!info) throw new HttpError(409, 'A empresa ativa não possui um local de estoque ativo. Cadastre um local antes de movimentar o estoque.');
  return info.nome;
}

/** Resolve o Local padrão (ou o primeiro ativo) somente dentro da empresa ativa. */
export async function getDefaultLocalInfo(
  tx: Tx | undefined,
  escopo: EscopoEmpresa
): Promise<{ id: number; nome: string } | null> {
  const s = getStore();
  const r = getResource('locais')!;
  const empresa_id = escopo.empresaId;
  const padroes = await s.list(r, { page: 1, pageSize: 2, filter: { empresa_id, padrao: true } }, tx ?? undefined);
  if (padroes.total > 1) {
    throw new HttpError(409, 'A empresa ativa possui mais de um local padrão. Corrija a configuração antes de movimentar o estoque.');
  }
  const padrao = padroes.rows[0];
  if (padrao) {
    if (!ativoYn(padrao)) throw new HttpError(409, 'O local padrão da empresa ativa está inativo. Escolha um local padrão ativo antes de movimentar o estoque.');
    return { id: Number(padrao.id), nome: String(padrao.nome) };
  }
  const ativos = await s.list(r, {
    page: 1,
    pageSize: 2,
    sort: 'nome',
    dir: 'asc',
    filter: { empresa_id, ativo: true },
  }, tx ?? undefined);
  // Onboarding (ERP-03): empresa sem NENHUM local — instalação nova em
  // PostgreSQL, onde os locais de exemplo do modo demonstração não existem —
  // provisiona o local padrão na primeira operação que depende dele, para que
  // receber compra, faturar venda e movimentar estoque funcionem sem SQL manual.
  // A regra é deliberadamente estreita: só provisiona quando não há local algum.
  // Se a empresa TEM locais (mesmo inativos), a decisão de não usar nenhum é do
  // administrador e a resposta continua sendo o 409 explicativo de sempre.
  if (ativos.total === 0) {
    const quantidade = await s.countWhere(r, { empresa_id }, tx ?? undefined);
    if (quantidade === 0) {
      const criado = await provisionarLocalPadrao(empresa_id, tx);
      if (criado) return criado;
    }
  }
  if (ativos.total > 1) {
    throw new HttpError(409, 'A empresa ativa não possui um local padrão único. Defina o local padrão antes de movimentar o estoque.');
  }
  if (ativos.rows.length === 1) return { id: Number(ativos.rows[0].id), nome: String(ativos.rows[0].nome) };
  return null;
}

function ativoYn(row: Row): boolean {
  const v = row.ativo;
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE' || v === 'on' || v === 'sim';
}

/** Ao marcar um local como padrão, desmarca os demais da mesma empresa. */
async function ensureLocalPadraoUnico(data: Payload, before: Row | null, tx: Tx, escopo: EscopoEmpresa): Promise<void> {
  if (data.padrao !== true) return;
  const s = getStore();
  const r = getResource('locais')!;
  const demais = await s.list(r, {
    page: 1,
    pageSize: 1000,
    filter: { empresa_id: escopo.empresaId, padrao: true },
  }, tx ?? undefined);
  if (demais.total > demais.rows.length) throw new HttpError(409, 'Há mais locais padrão que o limite de leitura segura. Corrija a configuração antes de continuar.');
  for (const l of demais.rows) {
    if (!before || Number(l.id) !== Number(before.id)) {
      await s.update(r, Number(l.id), { padrao: false }, tx);
    }
  }
}

/** Mantém um padrão ativo independente em cada empresa. */
async function garantirLocalPadrao(tx: Tx, escopo: EscopoEmpresa): Promise<void> {
  const s = getStore();
  const r = getResource('locais')!;
  const filtroPadrao = { empresa_id: escopo.empresaId, padrao: true };
  const totalPadroes = await s.countWhere(r, filtroPadrao, tx ?? undefined);
  if (totalPadroes > 1) throw new HttpError(409, 'Há mais de um local padrão nesta empresa. Corrija a configuração antes de continuar.');
  const padrao = await s.findOneWhere(r, filtroPadrao, tx ?? undefined);
  if (padrao && ativoYn(padrao)) return;
  const ativos = await s.list(r, {
    page: 1,
    pageSize: 1,
    sort: 'nome',
    dir: 'asc',
    filter: { empresa_id: escopo.empresaId, ativo: true },
  }, tx ?? undefined);
  if (!ativos.rows.length) return;
  await s.update(r, Number(ativos.rows[0].id), { padrao: true }, tx);
}

// ----------------------------------------------------------------------------
// Locais de estoque: gestão livre — a decisão é do administrador
// ----------------------------------------------------------------------------
// O local NÃO fica preso ao sistema: pode ser incluído, alterado e excluído
// mesmo quando já está em uso (saldos, movimentações, inventários, vendas).
//   • Renomear propaga o novo nome para todo o sistema (o nome do local é a
//     chave de texto do estoque).
//   • Excluir desfaz apenas os vínculos (chaves estrangeiras); o histórico
//     permanece com o nome do local como texto — nada é apagado.
// Gerente mantém o acesso normal, mas excluir/renomear local EM USO (ou excluir
// o último local ativo) é decisão exclusiva do administrador.

export type UsoLocal = { saldos: number; movimentacoes: number; inventarios: number; emUso: boolean };

/** Conta apenas vínculos por ID canônico; texto legado ambíguo não é atribuído a nenhum local. */
async function contarVinculos(r: Resource, colId: string, id: number, tx?: Tx): Promise<number> {
  return getStore().countWhere(r, { [colId]: id }, tx);
}

/** Quantos saldos, movimentações e inventários apontam para o ID deste local. */
export async function usoDoLocal(local: Row, tx?: Tx): Promise<UsoLocal> {
  const id = Number(local.id);
  const saldos = await contarVinculos(getResource('estoques')!, 'local_id', id, tx);
  const movOrigem = await contarVinculos(getResource('movimentacoes')!, 'local_id', id, tx);
  const movDestino = await contarVinculos(getResource('movimentacoes')!, 'local_destino_id', id, tx);
  const inventarios = await contarVinculos(getResource('inventarios')!, 'local_id', id, tx);
  const movimentacoes = movOrigem + movDestino;
  return { saldos, movimentacoes, inventarios, emUso: saldos + movimentacoes + inventarios > 0 };
}

/**
 * Anota cada local com o uso (a UI usa isso para avisar antes de excluir/renomear).
 *
 * PERF-03 — SEM N+1. Antes, cada local da página disparava 5 consultas
 * (4 contagens em `usoDoLocal` + a contagem de ativos), ou seja 25 consultas
 * para uma página de 5 locais e 50 para uma de 10 — cada uma um round-trip
 * completo ao PostgreSQL gerenciado. Agora o custo é CONSTANTE em relação ao
 * número de linhas: 4 agregações (GROUP BY) para a página inteira + 1 contagem
 * por EMPRESA distinta (locais são poucos por tenant).
 *
 * Os números devolvidos são idênticos aos de `usoDoLocal` (mesmas tabelas,
 * mesmas colunas, mesmo recorte — inclusive sem filtro de empresa na contagem
 * de vínculos, porque o `id` do local já é único no tenant).
 */
async function anotarUsoLocal(r: Resource, rows: Row[]): Promise<void> {
  if (r.key !== 'locais' || !rows.length) return;
  const ids = rows.map((row) => Number(row.id)).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return;
  const s = getStore();
  const estoques = getResource('estoques')!;
  const movimentacoes = getResource('movimentacoes')!;
  const inventarios = getResource('inventarios')!;

  const empresas = [
    ...new Set(rows.map((row) => Number(row.empresa_id ?? EMPRESA_PADRAO)).filter((n) => Number.isInteger(n))),
  ];
  const empresaDoRow = (row: Row) => Number(row.empresa_id ?? EMPRESA_PADRAO);

  const [saldos, movOrigem, movDestino, inventariosPorLocal, ativosPorEmpresa] = await Promise.all([
    s.countByColumn(estoques, 'local_id', ids),
    s.countByColumn(movimentacoes, 'local_id', ids),
    s.countByColumn(movimentacoes, 'local_destino_id', ids),
    s.countByColumn(inventarios, 'local_id', ids),
    Promise.all(
      empresas.map(async (empresaId) => [
        empresaId,
        await s.countWhere(r, { empresa_id: empresaId, ativo: true }),
      ] as const)
    ).then((pares) => new Map<number, number>(pares)),
  ]);

  for (const row of rows) {
    const id = Number(row.id);
    const nSaldos = saldos.get(id) ?? 0;
    const nMovs = (movOrigem.get(id) ?? 0) + (movDestino.get(id) ?? 0);
    const nInv = inventariosPorLocal.get(id) ?? 0;
    row.em_uso = nSaldos + nMovs + nInv > 0;
    row.uso_saldos = nSaldos;
    row.uso_movimentacoes = nMovs;
    row.uso_inventarios = nInv;
    row.eh_ultimo_ativo = ativoYn(row) && (ativosPorEmpresa.get(empresaDoRow(row)) ?? 0) <= 1;
  }
}

/**
 * Impede que dois locais ativos da mesma empresa coexistam diferindo apenas por
 * caixa/espaços (ex.: 'LOJA' × 'loja' — causa raiz da fragmentação histórica),
 * inclusive ao tentar reativar um local legado consolidado.
 */
async function validarNomeLocalSemColisaoCaixa(data: Payload, before: Row | null, tx: Tx, escopo: EscopoEmpresa): Promise<void> {
  const nome = String(data.nome ?? before?.nome ?? '').trim();
  if (!nome) return;
  const ficaraAtivo = data.ativo === undefined ? (before ? ativoYn(before) : true) : Boolean(data.ativo);
  if (!ficaraAtivo) return;
  const s = getStore();
  const existentes = await s.list(
    getResource('locais')!,
    { page: 1, pageSize: 1000, filter: { empresa_id: escopo.empresaId } },
    tx
  );
  const chave = nome.toLowerCase();
  const conflito = existentes.rows.find(
    (l) => (!before || Number(l.id) !== Number(before.id)) && ativoYn(l) && String(l.nome || '').trim().toLowerCase() === chave
  );
  if (conflito) {
    throw new HttpError(
      409,
      `Já existe outro local ativo chamado "${conflito.nome}" nesta empresa.`,
      { nome: 'Nome já cadastrado' }
    );
  }
}

/**
 * Valida a alteração de nome de um local. Retorna true quando o nome muda.
 * Local em uso só o administrador renomeia; o nome novo não pode colidir com
 * outro local nem com saldos já gravados (chave produto+tamanho+local).
 */
async function validarRenomeLocal(data: Payload, before: Row, actor: Actor, tx: Tx, escopo: EscopoEmpresa): Promise<boolean> {
  if (data.nome === undefined || data.nome === null) return false;
  const novo = String(data.nome).trim();
  const antigo = String(before.nome || '');
  if (!novo || novo === antigo) return false;
  const s = getStore();
  const uso = await usoDoLocal(before, tx);
  if (uso.emUso && actor.perfil !== 'admin') {
    throw new HttpError(
      403,
      `O local "${antigo}" está em uso (${uso.saldos} saldo(s), ${uso.movimentacoes} movimentação(ões), ${uso.inventarios} inventário(s)). Renomeá-lo é uma decisão do administrador.`
    );
  }
  const outro = await s.findOneWhere(getResource('locais')!, { nome: novo, empresa_id: escopo.empresaId }, tx);
  if (outro && Number(outro.id) !== Number(before.id)) {
    throw new HttpError(409, `Já existe outro local chamado "${novo}" nesta empresa.`, { nome: 'Nome já cadastrado' });
  }
  const colisao = await s.countWhere(getResource('estoques')!, { empresa_id: escopo.empresaId, local: novo }, tx);
  if (colisao > 0) {
    throw new HttpError(409, `Já existem saldos de estoque gravados com o nome "${novo}" nesta empresa. Escolha outro nome para não misturar os estoques.`, { nome: 'Conflito com saldos existentes' });
  }
  return true;
}

/** Propaga o nome apenas pelos vínculos canônicos deste ID e dentro da empresa. */
async function propagarRenomeLocal(before: Row, novo: string, tx: Tx): Promise<void> {
  const id = Number(before.id);
  const empresa_id = Number(before.empresa_id);
  await renomearOnde(getResource('estoques')!, 'local', 'local_id', id, novo, tx);
  await renomearOnde(getResource('movimentacoes')!, 'local', 'local_id', id, novo, tx);
  await renomearOnde(getResource('movimentacoes')!, 'local_destino', 'local_destino_id', id, novo, tx);
  await renomearOnde(getResource('inventarios')!, 'local', 'local_id', id, novo, tx);
  // Vendas históricas guardam somente texto; empresa + nome identificam o local
  // porque o nome é único dentro da empresa. Nenhuma outra empresa é alterada.
  await renomearOnde(getResource('vendas')!, 'local_saida', 'empresa_id', empresa_id, novo, tx, String(before.nome || ''));
}

/** Renomeia em lotes usando ID canônico (ou filtro tenantado para campos legados sem ID). */
async function renomearOnde(
  r: Resource,
  col: string,
  fk: string,
  id: number,
  novo: string,
  tx: Tx,
  legadoAntigo?: string
): Promise<void> {
  const s = getStore();
  const filtro = legadoAntigo === undefined ? { [fk]: id } : { [fk]: id, [col]: legadoAntigo };
  for (;;) {
    const rows = await s.list(r, { page: 1, pageSize: 1000, filter: filtro, sort: 'id', dir: 'asc' }, tx);
    if (!rows.rows.length) break;
    for (const row of rows.rows) await s.update(r, Number(row.id), { [col]: novo }, tx);
    if (rows.rows.length < 1000) break;
  }
}

/**
 * Exclusão com o local em uso: zera as chaves estrangeiras (`*_id`) que apontam
 * para o local. O nome do local permanece nos registros como texto — saldos,
 * movimentações e inventários continuam legíveis e auditáveis.
 */
async function desvincularLocal(local: Row, tx: Tx): Promise<void> {
  const id = Number(local.id);
  await desvincularTodos(getResource('estoques')!, 'local_id', id, tx);
  await desvincularTodos(getResource('movimentacoes')!, 'local_id', id, tx);
  await desvincularTodos(getResource('movimentacoes')!, 'local_destino_id', id, tx);
  await desvincularTodos(getResource('inventarios')!, 'local_id', id, tx);
}

/** Zera a coluna de vínculo em todos os registros que apontam para o local. */
async function desvincularTodos(r: Resource, col: string, id: number, tx: Tx): Promise<void> {
  const s = getStore();
  for (;;) {
    const rows = await s.list(r, { page: 1, pageSize: 1000, filter: { [col]: id }, sort: 'id', dir: 'asc' }, tx);
    if (!rows.rows.length) break;
    for (const row of rows.rows) await s.update(r, Number(row.id), { [col]: null }, tx);
    if (rows.rows.length < 1000) break;
  }
}

/** Resolve texto/ID para um Local canônico da empresa ativa. */
export async function resolveLocal(data: Payload, tx: Tx, escopo: EscopoEmpresa): Promise<void> {
  const s = getStore();
  const locais = getResource('locais')!;
  const rawId = data.local_id;
  const localId = rawId === undefined || rawId === null || rawId === '' ? null : Number(rawId);
  const nomeInformado = data.local === undefined || data.local === null ? '' : String(data.local).trim();
  let local: Row | null = null;

  if (localId !== null) {
    if (!Number.isInteger(localId) || localId <= 0) throw new HttpError(404, 'Local não encontrado.');
    local = await s.findOneWhere(locais, { id: localId, empresa_id: escopo.empresaId }, tx ?? undefined);
    if (!local) throw new HttpError(404, 'Local não encontrado.');
  } else if (nomeInformado) {
    const chave = nomeInformado.toLowerCase();
    const candidatos = await s.list(locais, { page: 1, pageSize: 1000, filter: { empresa_id: escopo.empresaId } }, tx ?? undefined);
    if (candidatos.total > candidatos.rows.length) {
      throw new HttpError(409, 'Há mais locais cadastrados que o limite de leitura segura.');
    }
    const equivalentes = candidatos.rows.filter((l) => String(l.nome || '').trim().toLowerCase() === chave);
    const ativos = equivalentes.filter((l) => ativoYn(l));
    if (ativos.length > 1) {
      throw new HttpError(409, 'O nome do local não identifica um único local desta empresa. Selecione pelo ID e corrija os cadastros duplicados.');
    }
    if (ativos.length === 1) {
      local = ativos[0];
    } else if (equivalentes.length > 0) {
      local = equivalentes[0];
    } else {
      throw new HttpError(404, 'Local não encontrado. Selecione um local cadastrado da empresa ativa.');
    }
  } else {
    const padrao = await getDefaultLocalInfo(tx, escopo);
    if (!padrao) throw new HttpError(409, 'A empresa ativa não possui um local de estoque ativo. Cadastre um local antes de movimentar o estoque.');
    local = await s.findOneWhere(locais, { id: padrao.id, empresa_id: escopo.empresaId }, tx ?? undefined);
    if (!local) throw new HttpError(404, 'Local não encontrado.');
  }

  if (!ativoYn(local)) throw new HttpError(409, 'O local selecionado está inativo. Escolha um local ativo.');
  data.local_id = Number(local.id);
  data.local = String(local.nome);
}

/**
 * Resolve o local para estorno de movimentação histórica (cancelamento de venda,
 * reabertura de OP ou estorno de compra). Se o movimento histórico apontar para
 * um local consolidado/inativo (ex.: local ID 6 'loja' consolidado em ID 3 'LOJA'),
 * direciona o estorno ao local operacional ativo equivalente (homônimo ativo por
 * caixa ou local padrão ativo da empresa), sem alterar a linha histórica e sem
 * recriar saldo em local inativo.
 */
export async function resolveLocalParaEstorno(mov: Row, tx: Tx, escopo: EscopoEmpresa): Promise<{ localId: number; local: string }> {
  const s = getStore();
  const locais = getResource('locais')!;
  const rawId = mov.local_id;
  const localId = rawId === undefined || rawId === null || rawId === '' || Number(rawId) <= 0 ? null : Number(rawId);
  const texto = String(mov.local || '').trim();
  if (localId === null && !texto) {
    throw new HttpError(409, 'Não é possível estornar uma movimentação histórica sem local de estoque válido. Nenhum saldo foi alterado.');
  }

  if (localId !== null) {
    const original = await s.findOneWhere(locais, { id: localId, empresa_id: escopo.empresaId }, tx);
    if (!original) throw new HttpError(404, 'Local não encontrado.');
    if (ativoYn(original)) {
      return { localId: Number(original.id), local: String(original.nome) };
    }
    // Local histórico desativado/consolidado: redireciona ao local operacional ativo da empresa.
    const chave = String(original.nome || texto).trim().toLowerCase();
    const todos = await s.list(locais, { page: 1, pageSize: 1000, filter: { empresa_id: escopo.empresaId } }, tx);
    const homonimoAtivo = todos.rows.find((l) => ativoYn(l) && String(l.nome || '').trim().toLowerCase() === chave);
    if (homonimoAtivo) {
      return { localId: Number(homonimoAtivo.id), local: String(homonimoAtivo.nome) };
    }
    const padrao = await getDefaultLocalInfo(tx, escopo);
    if (padrao) {
      return { localId: padrao.id, local: padrao.nome };
    }
    throw new HttpError(409, 'O local da movimentação histórica está inativo e a empresa não possui local operacional ativo.');
  }

  const localData: Record<string, unknown> = { local: texto };
  await resolveLocal(localData, tx, escopo);
  return { localId: Number(localData.local_id), local: String(localData.local) };
}

/** Referências de origem/estorno são gravadas apenas pelos fluxos internos que conhecem a relação entre os registros. */
async function validarReferenciasMovimentacaoManual(r: Resource, data: Payload, escopo: EscopoEmpresa, tx: Tx): Promise<void> {
  const s = getStore();
  await validarReferenciasDaEmpresa(r, data, escopo, (alvo, alvoId, empresaId, t) => s.findOneWhere(alvo, { id: alvoId, empresa_id: empresaId }, t), tx);
  if (r.key === 'movimentacoes' && data.compra_id !== undefined && data.compra_id !== null && data.compra_id !== '') {
    const compraId = Number(data.compra_id);
    if (!Number.isInteger(compraId) || compraId <= 0 || !await s.findOneWhere(getResource('compras')!, { id: compraId, empresa_id: escopo.empresaId }, tx)) {
      throw new HttpError(404, 'Compra não encontrada.');
    }
  }
  const internos = r.key === 'movimentacoes'
    ? ['compra_id', 'recebimento_id', 'item_compra_id', 'ordem_id', 'venda_id', 'movimentacao_estorno_id', 'estornado_em', 'estornado_por', 'devolucao_fornecedor_id']
    : ['compra_id', 'recebimento_id', 'item_compra_id', 'ordem_id', 'devolucao_fornecedor_id'];
  if (internos.some((campo) => data[campo] !== undefined && data[campo] !== null && data[campo] !== '')) {
    throw new HttpError(400, 'Vínculos de compra, produção e estorno são definidos pelo fluxo de origem e não podem ser informados em lançamento manual.');
  }
  if (r.key === 'movimentacoes' && data.estornado === true) {
    throw new HttpError(400, 'O estado de estorno é definido pelo sistema.');
  }
}

/** Movimentação de produtos acabados (entrada/saída/ajuste/transferência). */
async function createMovimentacao(data: Payload, actor: Actor, tx: Tx, escopo: EscopoEmpresa, manual = true): Promise<Row> {
  const s = getStore();
  const mov = getResource('movimentacoes')!;
  if (manual) await validarReferenciasMovimentacaoManual(mov, data, escopo, tx);
  const qtd = Number(data.quantidade);
  const tipo = String(data.tipo);

  if (tipo !== 'transferencia' && tipo !== 'ajuste' && qtd <= 0) {
    throw new HttpError(400, 'Para entrada e saída informe uma quantidade maior que zero.', { quantidade: 'Deve ser maior que zero' });
  }
  if (qtd === 0) throw new HttpError(400, 'A quantidade não pode ser zero.', { quantidade: 'Não pode ser zero' });

  await resolveLocal(data, tx, escopo);
  const local = String(data.local);
  const localId = Number(data.local_id);
  const produtoId = Number(data.produto_id);
  const tamanhoId = data.tamanho_id === null || data.tamanho_id === undefined || data.tamanho_id === '' ? null : Number(data.tamanho_id);
  data.tamanho_id = tamanhoId;
  const usuarioId = actor.id || null;

  // Nenhum tamanho fora da grade do produto; produto sem tamanho usa NULL.
  await validarTamanhoNaGrade(produtoId, tamanhoId, tx, escopo);

  // Transferência entre locais: em UMA transação, saída na origem + entrada no
  // destino — duas linhas ligadas por transferencia_id.
  if (tipo === 'transferencia') {
    if (qtd <= 0) throw new HttpError(400, 'Informe uma quantidade maior que zero.', { quantidade: 'Deve ser maior que zero' });
    const rawDest = data.local_destino_id;
    const destId = rawDest === undefined || rawDest === null || rawDest === '' ? null : Number(rawDest);
    if (!destId || !Number.isInteger(destId)) {
      throw new HttpError(400, 'Escolha o local de destino da transferência.', { local_destino_id: 'Campo obrigatório' });
    }
    const destino = await s.findOneWhere(getResource('locais')!, { id: destId, empresa_id: escopo.empresaId }, tx ?? undefined);
    if (!destino) throw new HttpError(404, 'Local de destino não encontrado.');
    if (!ativoYn(destino)) throw new HttpError(409, 'O local de destino está inativo.');
    const localDestino = String(destino.nome);
    if (destId === localId) throw new HttpError(400, 'A origem e o destino da transferência devem ser locais diferentes.', { local_destino_id: 'Escolha outro local' });

    const motivo = data.motivo ? String(data.motivo) : `Transferência para ${localDestino}`;
    // Retira na origem com a condição dentro do próprio UPDATE — ver tryAdjustStock.
    const retirado = await s.tryAdjustStock(produtoId, tamanhoId, local, -qtd, tx, 0, localId, escopo.empresaId);
    if (!retirado) {
      const origem = await s.findOneWhere(getResource('estoques')!, { empresa_id: escopo.empresaId, produto_id: produtoId, tamanho_id: tamanhoId, local }, tx ?? undefined);
      const atual = Number(origem?.quantidade ?? 0);
      throw new HttpError(409, `Saldo insuficiente para transferir: há ${atual} peça(s) em "${local}" e você quer transferir ${qtd}.`, { quantidade: `Saldo atual: ${atual}` });
    }
    const saida = await s.insert(mov, { empresa_id: escopo.empresaId, tipo: 'saida', produto_id: produtoId, tamanho_id: tamanhoId, local, local_id: data.local_id ?? null, local_destino: localDestino, local_destino_id: destId, quantidade: qtd, motivo, usuario_id: usuarioId }, tx);
    await s.insert(mov, { empresa_id: escopo.empresaId, tipo: 'entrada', produto_id: produtoId, tamanho_id: tamanhoId, local: localDestino, local_id: destId, transferencia_id: Number(saida.id), quantidade: qtd, motivo: `Transferência de ${local}`, usuario_id: usuarioId }, tx);
    await s.adjustStock(produtoId, tamanhoId, localDestino, qtd, tx, destId, escopo.empresaId);
    await s.update(mov, Number(saida.id), { transferencia_id: Number(saida.id) }, tx);
    await audit(tx, actor, 'criar', mov, Number(saida.id), `Transferência de ${qtd} un. de "${local}" para "${localDestino}" — ${await produtoTamanhoLabel(produtoId, tamanhoId, tx)}`, sanitize({ ...data, local, local_destino: localDestino }), saida);
    return (await s.get(mov, Number(saida.id), tx)) ?? saida;
  }

  const delta = tipo === 'saida' ? -qtd : qtd;
  if (delta < 0) {
    // O abatimento é a primeira coisa e é condicional na própria escrita: checar
    // o saldo antes e gravar depois deixaria duas vendas concorrentes tirarem a
    // mesma peça (e o saldo virar negativo).
    const aplicado = await s.tryAdjustStock(produtoId, tamanhoId, local, delta, tx, 0, localId, escopo.empresaId);
    if (!aplicado) {
      const saldo = await s.findOneWhere(getResource('estoques')!, { empresa_id: escopo.empresaId, produto_id: produtoId, tamanho_id: tamanhoId, local }, tx ?? undefined);
      const atual = Number(saldo?.quantidade ?? 0);
      throw new HttpError(409, `Saldo insuficiente: há ${atual} peça(s) em "${local}" e a movimentação retiraria ${Math.abs(delta)}.`, { quantidade: `Saldo atual: ${atual}` });
    }
  }

  const row = await s.insert(mov, { ...data, local, local_id: data.local_id ?? null, local_destino: data.local_destino ?? null, local_destino_id: data.local_destino_id ?? null, usuario_id: usuarioId }, tx);
  if (delta > 0) await s.adjustStock(produtoId, tamanhoId, local, delta, tx, localId, escopo.empresaId);
  const full = (await s.get(mov, row.id, tx)) ?? row;
  await audit(tx, actor, 'criar', mov, row.id, `${tipo === 'entrada' ? 'Entrada' : tipo === 'saida' ? 'Saída' : 'Ajuste'} de ${qtd} un. — ${full.produto_id__label ?? '#' + produtoId} ${full.tamanho_id__label ?? ''} (${local})`, sanitize(data), row);
  return full;
}

/** Rótulo "Produto tam. X" para auditoria. */
async function produtoTamanhoLabel(produtoId: number, tamanhoId: number | null, tx?: Tx): Promise<string> {
  const s = getStore();
  const p = await s.findOneWhere(getResource('produtos')!, { id: produtoId }, tx);
  const t = await s.findOneWhere(getResource('tamanhos')!, { id: tamanhoId }, tx);
  const nome = p ? labelOf(getResource('produtos')!, p) : `#${produtoId}`;
  return `${nome}${t ? ` tam. ${t.codigo}` : ''}`.trim();
}

/** Movimentação manual de insumo (módulo Estoque de Insumos). */
/**
 * LANÇA UMA MOVIMENTAÇÃO OFICIAL dentro de uma transação JÁ ABERTA.
 *
 * Existe para que documentos de negócio (transferência entre locais, reserva de
 * estoque) mudem o saldo pelo MESMO caminho de sempre — com validação de grade,
 * checagem condicional de saldo, estorno e auditoria — sem abrir uma segunda
 * transação nem escrever em `estoques` por conta própria.
 */
export async function lancarMovimentacaoDentro(data: Payload, actor: Actor, tx: Tx, escopo: EscopoEmpresa): Promise<Row> {
  return createMovimentacao(data, actor, tx, escopo);
}

/**
 * Saída/estorno de produto acabado vinculada a um fluxo de negócio validado
 * (devolução ao fornecedor). Não é lançamento manual: os vínculos de origem
 * (compra, item da compra, devolução) são definidos pelo documento que a chama.
 */
export async function lancarMovimentacaoInterna(data: Payload, actor: Actor, tx: Tx, escopo: EscopoEmpresa): Promise<Row> {
  return createMovimentacao(data, actor, tx, escopo, false);
}

/** Baixa/estorno de insumo vinculada a OP, chamada só por fluxos internos validados. */
export async function lancarMovimentacaoInsumoDaOrdem(data: Payload, actor: Actor, tx: Tx, escopo: EscopoEmpresa): Promise<Row> {
  return createMovimentacaoInsumo(data, actor, tx, escopo, false);
}

async function createMovimentacaoInsumo(data: Payload, actor: Actor, tx: Tx, escopo: EscopoEmpresa, manual = true): Promise<Row> {
  const s = getStore();
  const mov = getResource('movimentacoes_insumos')!;
  if (manual) await validarReferenciasMovimentacaoManual(mov, data, escopo, tx);
  const qtd = Number(data.quantidade);
  const tipo = String(data.tipo);
  if (qtd === 0) throw new HttpError(400, 'A quantidade não pode ser zero.', { quantidade: 'Não pode ser zero' });
  if (tipo !== 'ajuste' && qtd <= 0) {
    throw new HttpError(400, 'Para entrada e saída informe uma quantidade maior que zero.', { quantidade: 'Deve ser maior que zero' });
  }
  const insumoId = Number(data.insumo_id);
  if (!Number.isInteger(insumoId) || insumoId <= 0) throw new HttpError(404, 'Insumo não encontrado.');
  const insumo = await s.findOneWhere(getResource('insumos')!, { id: insumoId, empresa_id: escopo.empresaId }, tx);
  if (!insumo) throw new HttpError(404, 'Insumo não encontrado.');
  const delta = tipo === 'saida' ? -qtd : qtd;
  if (delta < 0) await validarDisponivelInsumo(escopo.empresaId, insumoId, -delta, data.ordem_id ? Number(data.ordem_id) : null, tx);
  const atual = await s.insumoStock(insumoId, tx, escopo.empresaId);
  if (atual + delta < 0) {
    const nome = labelOf(getResource('insumos')!, insumo);
    throw new HttpError(409, `Saldo insuficiente do insumo: há ${atual} de ${nome} e a movimentação retiraria ${Math.abs(delta)}.`, { quantidade: `Saldo atual: ${atual}` });
  }
  const row = await s.insert(mov, { ...data, empresa_id: escopo.empresaId, usuario_id: actor.id || null }, tx);
  await s.adjustInsumoStock(insumoId, delta, tx, escopo.empresaId);
  const nome = labelOf(getResource('insumos')!, insumo);
  const un = insumo.unidade || 'un';
  await audit(tx, actor, 'criar', mov, row.id, `${tipo === 'entrada' ? 'Entrada' : tipo === 'saida' ? 'Saída' : 'Ajuste'} de ${qtd} ${un} de ${nome}${data.motivo ? ` — ${data.motivo}` : ''}`, sanitize(data), row);
  return row;
}

/** Abrir inventário: congela apenas os saldos da empresa/local canônicos. */
export async function abrirInventarioSnapshot(row: Row, actor: Actor, tx: Tx, escopo: EscopoEmpresa) {
  const s = getStore();
  const local = String(row.local);
  const localId = Number(row.local_id);
  if (!Number.isInteger(localId) || localId <= 0 || !await s.findOneWhere(getResource('locais')!, { id: localId, empresa_id: escopo.empresaId }, tx)) {
    throw new HttpError(404, 'Local não encontrado.');
  }
  const rInventarios = getResource('inventarios')!;
  const filtroAberto = { empresa_id: escopo.empresaId, local_id: localId, status: 'aberto' };
  if (await s.countWhere(rInventarios, filtroAberto, tx) > 1) {
    throw new HttpError(409, 'Há mais de um inventário aberto para este local nesta empresa. Revise os dados antes de abrir outro.');
  }
  const aberto = await s.findOneWhere(rInventarios, filtroAberto, tx);
  if (aberto && Number(aberto.id) !== Number(row.id)) {
    throw new HttpError(409, `Já existe um inventário aberto para o local "${local}" nesta empresa. Feche-o antes de abrir outro.`);
  }
  const rEstoques = getResource('estoques')!;
  if (await s.countWhere(rEstoques, { empresa_id: escopo.empresaId, local, local_id: null }, tx) > 0) {
    throw new HttpError(409, 'Há saldos sem vínculo canônico para este local. Nada foi copiado; revise os dados históricos antes de abrir o inventário.');
  }
  const estoques = await s.list(rEstoques, {
    page: 1,
    pageSize: 20000,
    filter: { empresa_id: escopo.empresaId, local_id: localId },
  }, tx);
  const celulasSaldo = new Set<string>();
  for (const saldo of estoques.rows) {
    const chave = `${Number(saldo.produto_id)}:${saldo.tamanho_id === null || saldo.tamanho_id === undefined ? 'null' : Number(saldo.tamanho_id)}`;
    if (celulasSaldo.has(chave)) throw new HttpError(409, 'Há saldos duplicados para o mesmo produto/tamanho/local. Nada foi copiado ao inventário; revise os dados históricos.');
    celulasSaldo.add(chave);
    await validarTamanhoNaGrade(
      Number(saldo.produto_id),
      saldo.tamanho_id === null || saldo.tamanho_id === undefined ? null : Number(saldo.tamanho_id),
      tx,
      escopo
    );
  }
  // 2000 era o teto antigo e virava contagem silenciosa pela metade num local
  // maior — melhor recusar do que fechar um inventário incompleto.
  if (estoques.total > estoques.rows.length) {
    throw new HttpError(409, `O local "${local}" tem ${estoques.total} saldos e o snapshot só suporta ${estoques.rows.length} por inventário. Abra um inventário por produto/categoria.`);
  }
  const itensR = getResource('itens_inventario')!;
  const abcResult = Array.isArray(row.abc_resultado) ? row.abc_resultado as Array<Record<string, unknown>> : [];
  const abcByProduct = new Map(abcResult.map((x) => [Number(x.produto_id), x]));
  const unidadePorProduto = new Map<number, string>();
  if (row.modalidade === 'ciclica_abc') {
    const produtosSnapshot = await s.list(getResource('produtos')!, { page: 1, pageSize: 20000, filter: { empresa_id: escopo.empresaId } }, tx);
    if (produtosSnapshot.total > produtosSnapshot.rows.length) throw new HttpError(409, 'O cadastro de produtos excede o limite seguro do snapshot.');
    for (const produto of produtosSnapshot.rows) unidadePorProduto.set(Number(produto.id), String(produto.unidade || 'un'));
  }
  const linhas = estoques.rows
    .filter((e) => Number(e.quantidade) !== 0 || Number(e.estoque_min || 0) !== 0)
    .map((e) => {
      const abc = abcByProduct.get(Number(e.produto_id));
      return {
        empresa_id: escopo.empresaId,
        inventario_id: Number(row.id),
        produto_id: e.produto_id,
        tamanho_id: e.tamanho_id,
        saldo_sistema: Number(e.quantidade),
        contado: null,
        diferenca: 0,
        unidade: String((e as Row).unidade || unidadePorProduto.get(Number(e.produto_id)) || 'un'),
        classificacao_abc: abc?.classe ?? null,
        prioridade: abc?.prioridade ?? null,
      };
    });
  // Um INSERT por linha tornava abrir a contagem O(n) em round-trips (2 mil saldos
  // = 2 mil ida-e-volta no Postgres). Em lote é um statement só.
  await s.insertMany(itensR, linhas, tx);
  const n = linhas.length;
  await s.update(getResource('inventarios')!, Number(row.id), { aberto_por: actor.name }, tx);
  await s.audit(
    { usuario_id: actor.id || null, usuario: actor.name, acao: 'criar', recurso: 'inventarios', registro_id: Number(row.id), descricao: `Inventário #${row.id} aberto no local "${local}" — ${n} itens com saldo congelado${row.modalidade === 'ciclica_abc' ? ' e classificados pelo plano ABC' : ''}`, dados: { itens: n, modalidade: row.modalidade || 'inventario', classificacao_abc: row.abc_resultado || null }, empresa_id: empresaDoRegistroAudit(getResource('inventarios')!, row, actor) },
    tx
  );
}

/** Inventários: em edição, apenas observações, e somente enquanto estiver aberto. */
async function validarUpdateInventario(data: Payload, before: Row) {
  const permitidos = new Set(['observacoes', 'local', 'local_id']);
  const invalidos = Object.keys(data).filter((k) => !permitidos.has(k) && k !== 'atualizado_em' && k !== 'criado_em');
  if (invalidos.length) {
    throw new HttpError(400, 'Um inventário não pode ser alterado diretamente: use o fechamento (gera os ajustes) ou abra um novo.', { status: 'Use a ação "Fechar inventário"' });
  }
  if (before.status === 'fechado') {
    throw new HttpError(409, 'Este inventário já foi fechado e não pode mais ser alterado.');
  }
}
