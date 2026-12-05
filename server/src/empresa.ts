// ============================================================================
// MULTIEMPRESA — isolamento real por empresa.
//
// O ponto de partida é desconfiar do cliente. O id da empresa NUNCA vem do
// corpo da requisição nem da query string: ele é derivado do ator autenticado
// (`usuarios.empresa_id`), opcionalmente trocado por um seletor de empresa que
// vive na SESSÃO (claim `emp` do JWT) e que só é aceito se o usuário tiver
// aquela empresa concedida em `usuario_empresas`.
//
// A partir daí, três garantias:
//
//   1) LEITURA — toda listagem de recurso com escopo recebe um filtro
//      `empresa_id` obrigatório, somado (AND) a qualquer filtro do usuário.
//      Um `?f.empresa_id=2` enviado pelo cliente é descartado antes.
//
//   2) ACESSO DIRETO POR ID — `assertRegistroDaEmpresa` compara a empresa do
//      registro com a do escopo e responde 404 (e não 403) quando difere:
//      dizer "403" já vazaria a existência do registro da outra empresa.
//
//   3) ESCRITA — a empresa é SEMPRE carimbada pelo servidor na criação, e
//      jamais pode ser alterada numa edição. Além disso, toda referência
//      (`type: 'ref'`) apontando para um recurso com escopo é validada: não é
//      possível montar uma venda da Empresa A com um cliente da Empresa B.
//
// Consolidação (ver o grupo inteiro) é um privilégio EXPLÍCITO
// (`usuarios.pode_consolidar`) e só vale para leitura.
// ============================================================================
import { HttpError } from './errors';
import { getResource, type Resource } from './resources';
import type { ListParams, ListResult, Payload, Row, Store, Tx } from './store';

/** Empresa padrão do grupo (BROBOND) — criada pela migration 0016. */
export const EMPRESA_PADRAO = 1;

export type EscopoEmpresa = {
  /** Empresa ativa da sessão. */
  empresaId: number;
  /** Leitura consolidada do grupo (somente quem tem `pode_consolidar`). */
  consolidado: boolean;
  /** Empresas que o ator pode acessar. */
  permitidas: number[];
  /** Autoridade de escrita de grupo: admin da empresa-raiz, fora da consolidação. */
  adminGrupo?: boolean;
  /**
   * A06-14 — CARTEIRA do ator. Quando o usuário é um REPRESENTANTE (vinculado a
   * `representantes.usuario_id`), este é o id do representante dele e as
   * listagens/leituras comerciais ficam restritas a essa carteira. `null` (ou
   * ausente) = sem restrição de carteira — é o caso de admin/gerente e do
   * operador de backoffice NÃO vinculado a representante. Nunca vem do cliente:
   * é resolvido do vínculo cadastral no servidor.
   */
  carteira?: number | null;
};

export type AtorEmpresa = {
  id: number;
  perfil?: string;
  empresa_id?: number | null;
  pode_consolidar?: boolean;
  /** Empresa escolhida no seletor (claim `emp` do token de sessão). */
  empresa_sessao?: number | null;
  /** Empresas concedidas (carregadas no login). */
  empresas?: number[];
  /** Pedido explícito de consolidação nesta requisição. */
  consolidar?: boolean;
  /** A06-14 — id do representante do ator (resolvido do vínculo `usuario_id`). */
  carteira?: number | null;
};

/** Escopo de serviço (jobs, cron, importadores) — sem usuário na frente. */
export function escopoDeSistema(empresaId: number = EMPRESA_PADRAO): EscopoEmpresa {
  return { empresaId, consolidado: false, permitidas: [empresaId] };
}

/**
 * Escopo irrestrito. Usado SOMENTE por rotinas internas que já aplicam o
 * recorte por outro caminho (ex.: o motor 1. MEU NEGÓCIOS, que recebe
 * `empresa_id` como parâmetro de BI). Nunca derivável de input do usuário.
 */
export function escopoIrrestrito(): EscopoEmpresa {
  return { empresaId: EMPRESA_PADRAO, consolidado: true, permitidas: [] };
}

/**
 * Resolve o escopo do ator.
 *
 * - `empresa_id` da linha de `usuarios` é o padrão;
 * - o seletor de empresa da sessão (`empresa_sessao`) só vence se estiver
 *   entre as empresas concedidas;
 * - consolidar exige `pode_consolidar` E pedido explícito.
 */
export function escopoDoAtor(actor: AtorEmpresa | null | undefined): EscopoEmpresa {
  if (!actor) return escopoDeSistema();
  const padrao = Number(actor.empresa_id) > 0 ? Number(actor.empresa_id) : EMPRESA_PADRAO;
  const permitidas = normalizarPermitidas(actor, padrao);

  const selecionada = Number(actor.empresa_sessao);
  const empresaId = selecionada > 0 && permitidas.includes(selecionada) ? selecionada : padrao;

  const consolidado = actor.consolidar === true && actor.pode_consolidar === true;
  const adminGrupo = actor.perfil === 'admin' && padrao === EMPRESA_PADRAO && empresaId === EMPRESA_PADRAO && !consolidado;
  // A06-14: a carteira do ator só restringe quando o usuário é um REPRESENTANTE.
  // Admin/gerente (e o operador de backoffice sem vínculo) veem a empresa inteira.
  const carteira = consolidado || perfilSemCarteira(actor.perfil) ? null : idCarteiraValido(actor.carteira);
  return { empresaId, consolidado, permitidas, adminGrupo, carteira };
}

/** Perfis de GESTÃO que nunca são restritos pela própria carteira. */
function perfilSemCarteira(perfil: string | undefined): boolean {
  return perfil === 'admin' || perfil === 'gerente';
}

/** Normaliza o id de carteira: só inteiro positivo vira restrição; resto = null. */
function idCarteiraValido(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizarPermitidas(actor: AtorEmpresa, padrao: number): number[] {
  const lista = Array.isArray(actor.empresas) ? actor.empresas.map(Number).filter((n) => n > 0) : [];
  if (!lista.includes(padrao)) lista.push(padrao);
  return [...new Set(lista)];
}

/**
 * O que a auditoria precisa saber de um ator: só os campos de empresa. Tudo
 * opcional de propósito — aceita AuthUser, Actor, linha de usuário (Row) e
 * até o ator mínimo {id, name} dos fluxos internos (que cai na padrão).
 */
export type AtorAudit = {
  id?: number | null;
  name?: string | null;
  empresa_id?: number | null;
  pode_consolidar?: boolean;
  empresas?: number[];
  empresa_sessao?: number | null;
  consolidar?: boolean;
};

/**
 * Empresa de um evento de auditoria a partir do ATOR: o escopo da sessão no
 * momento do evento (empresa ativa). Usado quando a operação não tem um
 * registro-alvo com empresa própria (login, MFA, chat, troca de empresa...).
 * Ator sem empresa (jobs do sistema, ator mínimo {id, name}) cai na padrão.
 */
export function empresaDoAtorAudit(actor: AtorAudit | null | undefined): number {
  return escopoDoAtor(actor as AtorEmpresa).empresaId;
}

/**
 * Empresa EXPLÍCITA com fallback para o ator: para eventos sobre linhas de
 * tabelas internas sem Resource com escopo (cobranças de gateway, eventos de
 * comissão) — a empresa do fato quando conhecida, senão a da sessão.
 */
export function empresaExplicitaAudit(empresaId: unknown, actor: AtorAudit | null | undefined): number {
  const n = Number(empresaId);
  return Number.isInteger(n) && n > 0 ? n : empresaDoAtorAudit(actor);
}

/**
 * Empresa de um evento de auditoria sobre um REGISTRO: a empresa do PRÓPRIO
 * registro quando o recurso tem escopo — inclusive em modo consolidado, onde
 * o ator pode tocar um registro de outra empresa — senão a do ator.
 * Recebe a linha ANTES da operação (update/delete) ou a linha carimbada
 * (create), nunca dado lido depois.
 */
export function empresaDoRegistroAudit(r: Resource, row: Row | null | undefined, actor: AtorAudit | null | undefined): number {
  if (row && temEscopoEmpresa(r)) {
    const dono = Number(row.empresa_id);
    if (Number.isInteger(dono) && dono > 0) return dono;
  }
  return empresaDoAtorAudit(actor);
}

/** O ator pode operar nesta empresa? */
export function podeAcessarEmpresa(actor: AtorEmpresa | null | undefined, empresaId: number): boolean {
  const escopo = escopoDoAtor(actor);
  return escopo.permitidas.includes(Number(empresaId));
}

/** Lança 403 quando a empresa pedida não foi concedida ao ator. */
export function exigirEmpresaPermitida(actor: AtorEmpresa | null | undefined, empresaId: number): number {
  const alvo = Number(empresaId);
  if (!Number.isInteger(alvo) || alvo <= 0) throw new HttpError(400, 'Empresa inválida.');
  if (!podeAcessarEmpresa(actor, alvo)) {
    throw new HttpError(403, 'Você não tem acesso a esta empresa.');
  }
  return alvo;
}

// ---------------------------------------------------------------------------
// Recursos com escopo
// ---------------------------------------------------------------------------

/** O recurso é isolado por empresa? (declarado em resources.ts) */
export function temEscopoEmpresa(r: Resource): boolean {
  return r.empresa === true;
}

/**
 * Filtro de empresa a aplicar numa listagem.
 * `null` = sem recorte (recurso global ou leitura consolidada autorizada).
 */
export function filtroEmpresa(r: Resource, escopo: EscopoEmpresa | null | undefined): number | null {
  if (!escopo || !temEscopoEmpresa(r)) return null;
  if (escopo.consolidado) return null;
  return escopo.empresaId;
}

/**
 * Sanitiza os filtros recebidos do cliente e aplica o recorte do servidor.
 * `f.empresa_id` enviado pelo usuário é SEMPRE descartado.
 */
export function aplicarFiltroEmpresa(
  r: Resource,
  filter: Record<string, unknown> | undefined,
  escopo: EscopoEmpresa | null | undefined
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> = { ...(filter || {}) };
  if (temEscopoEmpresa(r)) delete base.empresa_id;
  const alvo = filtroEmpresa(r, escopo);
  if (alvo !== null) base.empresa_id = alvo;
  return Object.keys(base).length ? base : undefined;
}

/** Um registro lido do banco pertence ao escopo? */
export function registroNoEscopo(r: Resource, row: Row | null | undefined, escopo: EscopoEmpresa | null | undefined): boolean {
  if (!row) return false;
  if (!temEscopoEmpresa(r) || !escopo) return true;
  if (escopo.consolidado) return true;
  const dono = row.empresa_id === null || row.empresa_id === undefined ? EMPRESA_PADRAO : Number(row.empresa_id);
  return dono === escopo.empresaId;
}

// ============================================================================
// A06-14 — RECORTE DE CARTEIRA (representante)
//
// Quando o ator é um representante (escopo.carteira preenchido), as linhas
// comerciais que declaram `escopo` (o nome da coluna do representante dono) só
// são visíveis se pertencerem à própria carteira. O recorte é do SERVIDOR:
// aplica-se igual à listagem e ao acesso direto por id, e nunca depende de um
// filtro enviado pelo cliente. Para admin/gerente e para o operador de
// backoffice sem vínculo, `escopo.carteira` é `null` e nada é recortado.
// ============================================================================

/** A carteira do ator restringe esta linha? `false` = sem restrição de carteira. */
export function foraDaCarteira(r: Resource, row: Row | null | undefined, escopo: EscopoEmpresa | null | undefined): boolean {
  if (!r.escopo || !escopo || escopo.consolidado) return false;
  // Clientes usam representante_cliente (vigência temporal); o helper síncrono não autoriza pelo campo legado.
  if (r.key === 'clientes' && idCarteiraValido(escopo.carteira) !== null) return true;
  const carteira = Number(escopo.carteira);
  if (!Number.isInteger(carteira) || carteira <= 0) return false;
  if (!row) return true;
  return Number(row[r.escopo]) !== carteira;
}

function dataCarteiraISO(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value !== 'string') return null;
  const valueISO = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueISO)) return null;
  const parsed = new Date(valueISO + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === valueISO ? valueISO : null;
}

function vinculoCarteiraVigente(row: Row, hoje: string): boolean {
  if (String(row.status ?? 'ativo') !== 'ativo') return false;
  const inicio = dataCarteiraISO(row.inicio);
  if (!inicio || inicio > hoje) return false;
  if (row.fim === null || row.fim === undefined || row.fim === '') return true;
  const fim = dataCarteiraISO(row.fim);
  return fim !== null && fim >= hoje;
}

/**
 * Acesso de leitura à carteira temporal: vínculo vigente OU histórico encerrado.
 * Cancelamentos e vínculos com início futuro nunca concedem acesso. A vigência
 * histórica preserva Customer 360, LGPD e relatórios de clientes já transferidos.
 */
function vinculoCarteiraAcessivel(row: Row, hoje: string): boolean {
  const status = String(row.status ?? 'ativo');
  if (status !== 'ativo' && status !== 'encerrado') return false;
  const inicio = dataCarteiraISO(row.inicio);
  if (!inicio || inicio > hoje) return false;
  const fimInformado = row.fim !== null && row.fim !== undefined && row.fim !== '';
  if (!fimInformado) return status === 'ativo';
  const fim = dataCarteiraISO(row.fim);
  return fim !== null && fim >= inicio;
}

/** IDs de clientes atuais e históricos autorizados pela carteira TEMPORAL; o campo legado não participa. */
export async function idsClientesDaCarteira(store: Store, escopo: EscopoEmpresa, tx?: Tx): Promise<Set<number> | null> {
  const carteira = idCarteiraValido(escopo.carteira);
  if (escopo.consolidado || carteira === null) return null;
  const recurso = getResource('representante_cliente');
  if (!recurso) return new Set<number>();
  const hoje = new Date().toISOString().slice(0, 10);
  const pageSize = 5_000;
  const ids = new Set<number>();
  let page = 1;
  let total = 0;
  do {
    const result = await store.list(recurso, {
      page,
      pageSize,
      filter: { empresa_id: escopo.empresaId, representante_id: carteira },
    }, tx);
    total = result.total;
    for (const link of result.rows) {
      if (!vinculoCarteiraAcessivel(link, hoje)) continue;
      const clienteId = Number(link.cliente_id);
      if (Number.isSafeInteger(clienteId) && clienteId > 0) ids.add(clienteId);
    }
    page += 1;
  } while ((page - 1) * pageSize < total);
  return ids;
}

/**
 * Consulta paginada compartilhada para autorização temporal da carteira.
 * A política (histórico acessível vs. vínculo vigente) permanece no predicado
 * recebido; este helper centraliza apenas a busca tenant-scoped e a paginação.
 */
async function clienteTemVinculoCarteira(
  store: Store,
  clienteId: number,
  escopo: EscopoEmpresa,
  tx: Tx | undefined,
  filtroAdicional: Record<string, unknown>,
  aceitar: (link: Row, hoje: string) => boolean,
): Promise<boolean> {
  const carteira = idCarteiraValido(escopo.carteira);
  if (escopo.consolidado || carteira === null) return true;
  if (!Number.isSafeInteger(clienteId) || clienteId <= 0) return false;
  const recurso = getResource('representante_cliente');
  if (!recurso) return false;

  const hoje = new Date().toISOString().slice(0, 10);
  const pageSize = 500;
  const filter = {
    empresa_id: escopo.empresaId,
    representante_id: carteira,
    cliente_id: clienteId,
    ...filtroAdicional,
  };
  let page = 1;
  let total = 0;
  do {
    const result = await store.list(recurso, { page, pageSize, filter }, tx);
    total = result.total;
    if (result.rows.some((link) => aceitar(link, hoje))) return true;
    page += 1;
  } while ((page - 1) * pageSize < total);
  return false;
}

/** Confere acesso de leitura a cliente atual ou histórico da própria carteira. */
export async function clienteNaCarteira(store: Store, clienteId: number, escopo: EscopoEmpresa, tx?: Tx): Promise<boolean> {
  return clienteTemVinculoCarteira(store, clienteId, escopo, tx, {}, vinculoCarteiraAcessivel);
}

/** Confere autorização de escrita: somente vínculo atualmente vigente. */
export async function clienteNaCarteiraVigente(store: Store, clienteId: number, escopo: EscopoEmpresa, tx?: Tx): Promise<boolean> {
  return clienteTemVinculoCarteira(store, clienteId, escopo, tx, { status: 'ativo' }, vinculoCarteiraVigente);
}

/** Lista clientes com paginação correta e recorte temporal do servidor. */
export async function listarClientesDaCarteira(
  store: Store,
  recurso: Resource,
  params: ListParams,
  escopo: EscopoEmpresa,
  tx?: Tx
): Promise<ListResult> {
  const carteiraIds = await idsClientesDaCarteira(store, escopo, tx);
  const filter = aplicarFiltroEmpresa(recurso, params.filter, escopo);
  if (carteiraIds !== null && carteiraIds.size === 0) {
    return { rows: [], total: 0, page: params.page, pageSize: params.pageSize };
  }
  const pageSize = 5_000;
  const candidatos: Row[] = [];
  let page = 1;
  let totalCandidatos = 0;
  do {
    const result = await store.list(recurso, { ...params, page, pageSize, filter }, tx);
    totalCandidatos = result.total;
    candidatos.push(...result.rows);
    page += 1;
  } while ((page - 1) * pageSize < totalCandidatos);
  const visiveis = carteiraIds === null ? candidatos : candidatos.filter((cliente) => carteiraIds.has(Number(cliente.id)));
  const inicio = (params.page - 1) * params.pageSize;
  return {
    rows: visiveis.slice(inicio, inicio + params.pageSize),
    total: visiveis.length,
    page: params.page,
    pageSize: params.pageSize,
  };
}

/**
 * Aplica o recorte de carteira a um filtro de listagem. Como as tabelas do
 * representante são recortadas pelo representante PRINCIPAL (`representante_id`),
 * o vínculo múltiplo vive em `venda_atribuicao`; o filtro por `representante_id`
 * é o recorte principal e a atribuição secundária é tratada no endpoint próprio.
 */
export function aplicarFiltroCarteira(
  r: Resource,
  filter: Record<string, unknown> | undefined,
  escopo: EscopoEmpresa | null | undefined
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> = { ...(filter || {}) };
  if (!r.escopo || !escopo || escopo.consolidado) return Object.keys(base).length ? base : undefined;
  // Listagens de clientes exigem listarClientesDaCarteira; o caminho legado retorna conjunto vazio.
  if (r.key === 'clientes' && idCarteiraValido(escopo.carteira) !== null) return { ...base, id: -1 };
  const carteira = Number(escopo.carteira);
  if (!Number.isInteger(carteira) || carteira <= 0) return Object.keys(base).length ? base : undefined;
  // O recorte do servidor SEMPRE vence: descarta o que o cliente tentou injetar.
  base[r.escopo] = carteira;
  return base;
}

/**
 * Acesso direto por id. Responde 404 (e não 403) quando o registro é de outra
 * empresa: a existência de um id alheio não é informação a vazar.
 */
export function assertRegistroDaEmpresa(r: Resource, row: Row | null | undefined, escopo: EscopoEmpresa | null | undefined): Row {
  if (!row || !registroNoEscopo(r, row, escopo) || foraDaCarteira(r, row, escopo)) {
    throw new HttpError(404, `${r.singular} não encontrado(a).`);
  }
  return row;
}

/**
 * UX-02.1 — leitura especializada por ID dentro do tenant ativo.
 *
 * Handlers especializados frequentemente precisam carregar o registro raiz e,
 * em seguida, seus relacionados. Este helper faz a busca já com `empresa_id`
 * no predicado (em vez de ler globalmente e só filtrar depois) e devolve o
 * mesmo 404 usado pelo restante da API para ID inexistente ou de outra
 * empresa. `consolidado` continua sendo uma leitura autorizada; chamadas de
 * escrita devem usar `assertRegistroDaEmpresaParaEscrita` no registro lido.
 */
export async function buscarRegistroDaEmpresa<T extends Row>(
  lerPorId: (id: number) => Promise<T | null>,
  buscarNoTenant: (where: Payload) => Promise<T | null>,
  r: Resource,
  id: number,
  escopo: EscopoEmpresa | null | undefined,
  tx?: Tx
): Promise<T> {
  void tx;
  if (temEscopoEmpresa(r) && escopo && !escopo.consolidado) {
    const row = await buscarNoTenant({ id, empresa_id: escopo.empresaId });
    if (!row) throw new HttpError(404, `${r.singular} não encontrado(a).`);
    return row;
  }
  return assertRegistroDaEmpresa(r, await lerPorId(id), escopo) as T;
}

/** Consolidação amplia leituras, mas nunca transforma uma escrita em operação multiempresa. */
export function assertRegistroDaEmpresaParaEscrita(
  r: Resource,
  row: Row | null | undefined,
  escopo: EscopoEmpresa | null | undefined
): Row {
  const estrito = escopo?.consolidado ? { ...escopo, consolidado: false } : escopo;
  return assertRegistroDaEmpresa(r, row, estrito);
}

/**
 * Carimba a empresa no payload de criação. O valor vindo do cliente é
 * ignorado — quem decide é o servidor.
 */
export function carimbarEmpresa(r: Resource, data: Payload, escopo: EscopoEmpresa | null | undefined): Payload {
  if (!temEscopoEmpresa(r)) return data;
  data.empresa_id = escopo ? escopo.empresaId : EMPRESA_PADRAO;
  return data;
}

/**
 * Edição: a empresa de um registro nunca muda por um PUT. Remover a chave é
 * suficiente — o store só grava o que está no payload.
 */
export function protegerEmpresaNaEdicao(r: Resource, data: Payload): Payload {
  if (temEscopoEmpresa(r)) delete data.empresa_id;
  return data;
}

/** A06-14 — na edição, o dono da carteira não pode ser reatribuído por um representante. */
export function protegerCarteiraNaEdicao(r: Resource, data: Payload, escopo: EscopoEmpresa | null | undefined): Payload {
  // representante_id em clientes é legado e nunca pode ser atualizado por uma carteira temporal.
  // A autorização já foi validada por clienteNaCarteira no serviço assíncrono.
  if (r.key === 'clientes' && idCarteiraDoEscopo(escopo) !== null) {
    delete data[r.escopo!];
    return data;
  }
  const carteira = carteiraDeEscrita(r, escopo);
  if (carteira !== null) data[r.escopo!] = carteira;
  return data;
}

/** Id de carteira a impor numa escrita — `null` quando o ator não é representante. */
export function idCarteiraDoEscopo(escopo: EscopoEmpresa | null | undefined): number | null {
  if (!escopo || escopo.consolidado) return null;
  const carteira = Number(escopo.carteira);
  return Number.isInteger(carteira) && carteira > 0 ? carteira : null;
}

/** Id de carteira a impor numa escrita — `null` quando o recurso não é escopado. */
function carteiraDeEscrita(r: Resource, escopo: EscopoEmpresa | null | undefined): number | null {
  if (!r.escopo) return null;
  return idCarteiraDoEscopo(escopo);
}

// ---------------------------------------------------------------------------
// Integridade referencial entre empresas
// ---------------------------------------------------------------------------

type LeitorRegistro = (r: Resource, id: number, empresaId: number, tx?: Tx) => Promise<Row | null>;

/**
 * Impede o "ID forjado": uma venda da Empresa A não pode referenciar um
 * cliente, produto, representante ou conta da Empresa B, ainda que o id exista
 * e a FK do banco aceite.
 *
 * Percorre apenas os campos `type: 'ref'` cujo recurso-alvo também tem escopo.
 */
export async function validarReferenciasDaEmpresa(
  r: Resource,
  data: Payload,
  escopo: EscopoEmpresa | null | undefined,
  ler: LeitorRegistro,
  tx?: Tx
): Promise<void> {
  if (!escopo) return;
  // A consolidação autoriza leitura, nunca uma escrita que combine empresas.
  // Em operações de escrita a referência precisa pertencer à empresa ativa.
  const escopoEscrita = escopo.consolidado ? { ...escopo, consolidado: false } : escopo;
  for (const field of r.fields) {
    if (field.type !== 'ref' || !field.ref) continue;
    const valor = data[field.name];
    if (valor === undefined || valor === null || valor === '') continue;
    const alvo = getResource(field.ref);
    if (!alvo || !temEscopoEmpresa(alvo)) continue;
    const id = Number(valor);
    if (!Number.isInteger(id) || id <= 0) continue;
    const row = await ler(alvo, id, escopoEscrita.empresaId, tx);
    // O mesmo 404 cobre IDs inexistentes e IDs existentes em outra empresa:
    // a API não confirma nem o nome nem o dono de uma referência estrangeira.
    if (!row || !registroNoEscopo(alvo, row, escopoEscrita)) {
      throw new HttpError(404, `${field.label} não encontrado(a).`);
    }
  }
}
