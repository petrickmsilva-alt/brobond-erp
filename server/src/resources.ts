// ============================================================
// Definição dos recursos (módulos com cadastro) do BROBOND ERP.
//
// Este arquivo é a FONTE ÚNICA DE VERDADE para:
//   • validação dos dados recebidos pela API (validate.ts)
//   • montagem das consultas SQL (store.ts) — nomes de tabela/coluna
//     vêm SEMPRE daqui, nunca do input do usuário
//   • formulários e tabelas do front (via GET /api/meta)
//
// Para adicionar um campo em um módulo basta declará-lo aqui e criar a
// coluna no banco (db/schema.sql + migrate.ts).
// ============================================================

export type FieldType =
  | 'text'
  | 'textarea'
  | 'email'
  | 'phone'
  | 'document' // CPF/CNPJ
  | 'integer'
  | 'number'
  | 'money'
  | 'percent'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'select'
  | 'ref' // chave estrangeira para outro recurso
  | 'multiref' // lista de chaves estrangeiras (muitos-para-muitos; ex.: tamanhos de uma grade)
  | 'password'
  | 'color' // cor em hexadecimal (#RRGGBB) — exibe uma "bolinha" colorida
  | 'uf' // unidade federativa (SP, MG...) — validada contra a lista oficial
  | 'cep' // CEP brasileiro (normalizado para 8 dígitos)
  | 'images' // galeria de fotos do registro (virtual — tabela `arquivos`)
  | 'json'; // coluna JSONB: objeto/lista é serializado pelo store (JSON.stringify) para o driver

export type Tone = 'green' | 'red' | 'amber' | 'blue' | 'slate';

export type FieldOption = { value: string; label: string; tone?: Tone };

export type Field = {
  name: string;
  label: string;
  type: FieldType;
  /** obrigatório em criação e edição */
  required?: boolean;
  /** obrigatório apenas na criação (ex.: senha) */
  requiredOnCreate?: boolean;
  /** valor único global (usado para mensagens de erro amigáveis) */
  unique?: boolean;
  /** valor único dentro da empresa (`empresa_id`, valor), sem globalizar cadastros. */
  uniqueEmpresa?: boolean;
  options?: FieldOption[];
  /**
   * Opções de um `select` que vivem no BANCO, não no código.
   *
   * `GET /api/meta` resolve este campo para a empresa da sessão (ver
   * `metaComOpcoesDinamicas` em services.ts) e entrega as opções prontas no
   * campo `options`. Quando a empresa ainda não cadastrou nada, as `options`
   * estáticas acima funcionam como SEMENTE/COMPATIBILIDADE — nunca como
   * autoridade sobre o que existe.
   *
   * Usado pelo funil do CRM (`crm_oportunidades.etapa` ← `crm_etapas.chave`):
   * cadastrar uma etapa nova passa a permitir usá-la em uma oportunidade sem
   * alterar código.
   */
  optionsFrom?: {
    /** recurso de onde vêm as opções (ex.: 'crm_etapas') */
    resource: string;
    /** campo do recurso usado como `value` (padrão: 'id') */
    value?: string;
    /** campo do recurso usado como `label` (padrão: labelFields) */
    label?: string;
    /** só oferece registros ativos (padrão: true) */
    onlyActive?: boolean;
  };
  /** chave do recurso referenciado (type = 'ref') */
  ref?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  default?: unknown;
  /** aparece na tabela (padrão: true) */
  list?: boolean;
  /** aparece no formulário (padrão: true) */
  form?: boolean;
  /** exibido, mas não editável (ex.: criado_em) */
  readonly?: boolean;
  /** participa da busca textual */
  search?: boolean;
  /** não é coluna do banco (ex.: senha → senha_hash) */
  virtual?: boolean;
  hint?: string;
  placeholder?: string;
  /** ocupa a linha inteira no formulário */
  wide?: boolean;
  /** agrupa campos em uma seção do formulário (ex.: 'Fiscal') */
  section?: string;
  /** expressão regular (string) que o valor deve satisfazer */
  pattern?: string;
  /** mensagem quando `pattern` não é satisfeito */
  patternMessage?: string;
  /**
   * Para `type: 'document'`: restringe o documento aceito. O padrão ('ambos')
   * aceita CPF ou CNPJ. Em qualquer caso o dígito verificador É conferido.
   */
  documento?: 'cpf' | 'cnpj' | 'ambos';
  /**
   * Campo GTIN/EAN (código de barras de fábrica): além do `pattern`, o
   * DÍGITO VERIFICADOR GS1 é conferido (server/src/ean.ts). Só para campos
   * que são GTIN por definição — SKU interno nunca recebe esta flag.
   */
  gtin?: boolean;
};

export type ResourceOps = { create: boolean; update: boolean; delete: boolean };

/**
 * USO do cadastro — quantos registros de outro recurso apontam para ele.
 *
 * É a MESMA pergunta que o diagnóstico de vínculos responde antes da exclusão
 * ("onde esta cor é usada?"). Aqui ela é declarada no metadado para a listagem
 * mostrar a coluna "Utilização" com uma contagem REAL, sem número inventado e
 * sem SQL paralelo: o serviço usa `countWhere` do store (o mesmo mecanismo do
 * diagnóstico), sempre recortado pela empresa ativa quando o recurso dependente
 * é multiempresa.
 */
export type ResourceUso = {
  /** Recurso que aponta para este cadastro (ex.: 'produtos'). */
  recurso: string;
  /** Coluna do recurso dependente que guarda o id deste cadastro (ex.: 'cor_id'). */
  campo: string;
  /** Substantivo da contagem (ex.: 'produto'). */
  singular: string;
  /** Plural da contagem (ex.: 'produtos'). */
  plural: string;
};

/**
 * FILTRO RÁPIDO da listagem: um recorte de um clique (Todas / Ativas /
 * Inativas). Usa o mesmo contrato `f.<campo>` dos demais filtros — nada de
 * consulta paralela. `value` vazio significa "sem recorte".
 */
export type ResourceQuickFilter = {
  field: string;
  label: string;
  options: { value: string; label: string }[];
};

/**
 * Campos aceitos na BUSCA TEXTUAL da listagem (`?q=`).
 *
 * Sem esta lista, a busca cobre todo campo com `search: true`. Ela existe para
 * as telas em que "buscar" tem um recorte de domínio próprio — em Produtos, o
 * identificador que o operador tem em mãos (SKU, nome, código de barras,
 * referência do fornecedor). Os campos continuam sendo colunas reais (nunca
 * SQL interpolado) e continuam sujeitos ao tenant: o escopo é aplicado por
 * fora, como em qualquer listagem.
 */
export type ResourceSearchField =
  | string
  /** Coluna de outro recurso (join pelo label), ex.: categoria/coleção/cor. */
  | { ref: string; field?: string };

export type Resource = {
  key: string;
  table: string;
  label: string;
  singular: string;
  /** campos que identificam o registro (usado em selects e mensagens) */
  labelFields: string[];
  fields: Field[];
  orderBy?: { field: string; dir: 'asc' | 'desc' };
  ops: ResourceOps;
  adminOnly?: boolean;
  /** aviso exibido no topo do módulo */
  notice?: string;
  /** dados iniciais do modo demonstração (sem banco) */
  mock?: Record<string, unknown>[];
  /** recurso aceita fotos (galeria via tabela `arquivos`) */
  images?: { max: number };
  /** possui página de detalhe (/recurso/:id) */
  detail?: boolean;
  /** recurso interno: não aparece no menu nem na API genérica */
  internal?: boolean;
  /** perfil mínimo para acessar (admin > gerente > operador). Ex.: gerentePlus */
  minPerfil?: 'gerente' | 'admin';
  /**
   * RBAC de ESCRITA: perfil mínimo para incluir/alterar/excluir. A LEITURA
   * continua aberta a todos os perfis. Usado pelo catálogo COMPARTILHADO
   * (categorias, cores, grades, tamanhos): a lista global é lida por telas
   * operacionais (vendas/estoque/ordens/inventário), mas a nomenclatura só
   * pode ser reescrita por gerente/admin — um operador de qualquer empresa não
   * altera o cadastro que vale para todas as empresas (SEC-04/P1-01).
   */
  minPerfilEscrita?: 'gerente' | 'admin';
  /**
   * MULTIEMPRESA: a tabela tem `empresa_id` e o recurso é isolado por empresa.
   * Toda listagem ganha o filtro da empresa ativa, todo acesso por id é
   * verificado e a empresa é carimbada pelo servidor na criação.
   * Ver server/src/empresa.ts.
   */
  empresa?: boolean;
  /**
   * A06-14 — RECORTE DE CARTEIRA. Nome da coluna que guarda o representante
   * dono da linha. Quando o ator é um REPRESENTANTE (vínculo
   * `representantes.usuario_id`, resolvido no servidor em `empresa.ts`), a
   * listagem/leitura fica restrita às linhas cujo `escopo` é a própria carteira.
   * Perfis de gestão (admin/gerente) e o operador de backoffice sem vínculo não
   * são recortados. Nunca é inferido do corpo/query do cliente.
   */
  escopo?: string;
  /** Recorte da busca textual da listagem (padrão: todo campo com `search: true`). */
  searchFields?: ResourceSearchField[];
  /**
   * Filtros declarados da listagem, na ordem em que devem aparecer. Sem esta
   * lista, a tela deriva os filtros dos primeiros campos select/ref/boolean/data.
   * Declarar é o que garante que "categoria, coleção, cor, grade, formato,
   * status, preço e fornecedor" apareçam — e que a faixa de preço (campo
   * numérico) exista como filtro de mínimo/máximo.
   */
  filterFields?: string[];
  /** Contagem real de uso do cadastro (coluna "Utilização" da listagem). */
  uso?: ResourceUso;
  /** Filtros rápidos (um clique) da listagem, na ordem de exibição. */
  quickFilters?: ResourceQuickFilter[];
};

const ALL_OPS: ResourceOps = { create: true, update: true, delete: true };
const READ_ONLY: ResourceOps = { create: false, update: false, delete: false };

const ativo: Field = {
  name: 'ativo',
  label: 'Ativo',
  type: 'boolean',
  default: true,
};

const auditFields: Field[] = [
  { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false },
  { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true, list: false },
];

/**
 * Tabelas de trilha (eventos, log, histórico) são APPEND-ONLY: a linha nasce e
 * nunca é editada, então não existe `atualizado_em` no banco. Declarar o campo
 * faria o store tentar selecionar uma coluna que não existe.
 */
const auditAppendOnly: Field[] = [{ name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false }];

export const PERFIS: FieldOption[] = [
  { value: 'admin', label: 'Administrador', tone: 'amber' },
  { value: 'gerente', label: 'Gerente', tone: 'blue' },
  { value: 'operador', label: 'Operador', tone: 'slate' },
];

/** Indicador da Inscrição Estadual do destinatário (campo indIEDest da NF-e). */
export const INDICADOR_IE: FieldOption[] = [
  { value: '1', label: '1 — Contribuinte de ICMS', tone: 'green' },
  { value: '2', label: '2 — Isento de Inscrição Estadual', tone: 'amber' },
  { value: '9', label: '9 — Não contribuinte', tone: 'slate' },
];

/** COMPRAS 3.0 — vocabulário fechado da homologação de fornecedor. */
export const HOMOLOGACAO_STATUS: FieldOption[] = [
  { value: 'pendente', label: 'Pendente', tone: 'amber' },
  { value: 'em_analise', label: 'Em análise', tone: 'blue' },
  { value: 'homologado', label: 'Homologado', tone: 'green' },
  { value: 'suspenso', label: 'Suspenso', tone: 'red' },
  { value: 'bloqueado', label: 'Bloqueado', tone: 'red' },
];

export const HOMOLOGACAO_CATEGORIA: FieldOption[] = [
  { value: 'materia_prima', label: 'Matéria-prima', tone: 'blue' },
  { value: 'embalagem', label: 'Embalagem', tone: 'slate' },
  { value: 'acabamento', label: 'Acabamento / beneficiamento', tone: 'slate' },
  { value: 'servico', label: 'Serviço', tone: 'amber' },
  { value: 'logistica', label: 'Logística / transporte', tone: 'blue' },
  { value: 'quimico', label: 'Químico', tone: 'amber' },
  { value: 'outro', label: 'Outro', tone: 'slate' },
];

export const DOCUMENTO_FORNECEDOR: FieldOption[] = [
  { value: 'contrato_social', label: 'Contrato social', tone: 'slate' },
  { value: 'cartao_cnpj', label: 'Cartão CNPJ', tone: 'slate' },
  { value: 'certidao_federal', label: 'Certidão federal', tone: 'blue' },
  { value: 'certidao_estadual', label: 'Certidão estadual', tone: 'blue' },
  { value: 'certidao_municipal', label: 'Certidão municipal', tone: 'blue' },
  { value: 'certidao_fgts', label: 'Certidão FGTS', tone: 'blue' },
  { value: 'certidao_trabalhista', label: 'Certidão trabalhista', tone: 'blue' },
  { value: 'alvara', label: 'Alvará', tone: 'amber' },
  { value: 'outro', label: 'Outro', tone: 'slate' },
];

export const PESSOA: FieldOption[] = [
  { value: 'pj', label: 'Pessoa jurídica', tone: 'blue' },
  { value: 'pf', label: 'Pessoa física', tone: 'slate' },
  { value: 'estrangeiro', label: 'Estrangeiro', tone: 'amber' },
];

/** ONDA 4 / D1 — vocabulário do atendimento (SERVICE). */
export const SERVICE_PRIORIDADE: FieldOption[] = [
  { value: 'baixa', label: 'Baixa', tone: 'slate' },
  { value: 'media', label: 'Média', tone: 'blue' },
  { value: 'alta', label: 'Alta', tone: 'amber' },
  { value: 'urgente', label: 'Urgente', tone: 'red' },
];

export const SERVICE_STATUS: FieldOption[] = [
  { value: 'aberto', label: 'Aberto', tone: 'blue' },
  { value: 'em_atendimento', label: 'Em atendimento', tone: 'amber' },
  { value: 'aguardando_cliente', label: 'Aguardando cliente', tone: 'slate' },
  { value: 'resolvido', label: 'Resolvido', tone: 'green' },
  { value: 'fechado', label: 'Fechado', tone: 'slate' },
  { value: 'cancelado', label: 'Cancelado', tone: 'red' },
];

export const SERVICE_CANAL: FieldOption[] = [
  { value: 'interno', label: 'Interno', tone: 'slate' },
  { value: 'email', label: 'E-mail', tone: 'blue' },
  { value: 'telefone', label: 'Telefone', tone: 'blue' },
  { value: 'whatsapp', label: 'WhatsApp', tone: 'green' },
  { value: 'portal', label: 'Portal', tone: 'amber' },
  { value: 'chat', label: 'Chat', tone: 'amber' },
];

/** Bloco de endereço reaproveitado por clientes, fornecedores e empresas. */
function camposEndereco(section = 'Endereço'): Field[] {
  return [
    { name: 'cep', label: 'CEP', type: 'cep', maxLength: 9, list: false, section, placeholder: '00000-000', hint: 'Preencha o CEP e use “Buscar CEP” para completar o endereço.' },
    { name: 'logradouro', label: 'Logradouro', type: 'text', maxLength: 160, list: false, wide: true, section },
    { name: 'numero', label: 'Número', type: 'text', maxLength: 20, list: false, section },
    { name: 'complemento', label: 'Complemento', type: 'text', maxLength: 80, list: false, section },
    { name: 'bairro', label: 'Bairro', type: 'text', maxLength: 80, list: false, section },
    { name: 'cidade', label: 'Cidade', type: 'text', maxLength: 80, list: false, search: true, section },
    { name: 'uf', label: 'UF', type: 'uf', maxLength: 2, list: false, section },
    { name: 'codigo_municipio', label: 'Código IBGE do município', type: 'text', maxLength: 7, list: false, section, hint: 'Obrigatório na NF-e. Preenchido pela busca de CEP.' },
  ];
}

export const UNIDADES: FieldOption[] = [
  { value: 'un', label: 'Unidade (un)' },
  { value: 'pc', label: 'Peça (pç)' },
  { value: 'm', label: 'Metro (m)' },
  { value: 'cm', label: 'Centímetro (cm)' },
  { value: 'kg', label: 'Quilo (kg)' },
  { value: 'g', label: 'Grama (g)' },
  { value: 'l', label: 'Litro (l)' },
  { value: 'rl', label: 'Rolo (rl)' },
  { value: 'cx', label: 'Caixa (cx)' },
  { value: 'pct', label: 'Pacote (pct)' },
];

export const RESOURCES: Record<string, Resource> = {
  // Tabelas do bounded context CREATORS: recursos INTERNOS (não aparecem no
  // menu nem na API genérica) — existem para o store validar FK, listar por
  // empresa e a auditoria de arquitetura reconhecer a tabela. O CRUD real passa
  // pelos handlers dedicados de `creators.ts` (idempotentes e auditados).
  creator_profiles: {
    key: 'creator_profiles', table: 'creator_profiles', label: 'Creators', singular: 'Creator',
    labelFields: ['name'], internal: true, empresa: true, ops: READ_ONLY,
    fields: [
      { name: 'name', label: 'Nome', type: 'text' }, { name: 'platform', label: 'Plataforma', type: 'text' },
      { name: 'handle', label: 'Perfil', type: 'text' }, { name: 'niche', label: 'Nicho', type: 'text' },
      { name: 'status', label: 'Situação', type: 'text' }, { name: 'version', label: 'Versão', type: 'integer' },
      { name: 'created_by', label: 'Criado por', type: 'integer' }, { name: 'updated_by', label: 'Alterado por', type: 'integer' },
      { name: 'created_at', label: 'Criado em', type: 'datetime' }, { name: 'updated_at', label: 'Alterado em', type: 'datetime' },
    ],
  },
  creator_campaigns: {
    key: 'creator_campaigns', table: 'creator_campaigns', label: 'Campanhas de creator', singular: 'Campanha de creator',
    labelFields: ['name'], internal: true, empresa: true, ops: READ_ONLY,
    fields: [
      { name: 'name', label: 'Nome', type: 'text' }, { name: 'objective', label: 'Objetivo', type: 'text' },
      { name: 'starts_on', label: 'Início', type: 'date' }, { name: 'ends_on', label: 'Fim', type: 'date' },
      { name: 'status', label: 'Situação', type: 'text' }, { name: 'version', label: 'Versão', type: 'integer' },
      { name: 'created_by', label: 'Criado por', type: 'integer' }, { name: 'updated_by', label: 'Alterado por', type: 'integer' },
      { name: 'created_at', label: 'Criado em', type: 'datetime' }, { name: 'updated_at', label: 'Alterado em', type: 'datetime' },
    ],
  },
  creator_partnerships: {
    key: 'creator_partnerships', table: 'creator_partnerships', label: 'Parcerias de creator', singular: 'Parceria',
    labelFields: ['status'], internal: true, empresa: true, ops: READ_ONLY,
    fields: [
      { name: 'creator_id', label: 'Creator', type: 'integer' }, { name: 'campaign_id', label: 'Campanha', type: 'integer' },
      { name: 'coupon_id', label: 'Cupom', type: 'integer' }, { name: 'crm_campanha_id', label: 'Campanha de growth', type: 'integer' },
      { name: 'status', label: 'Situação', type: 'text' },
      { name: 'version', label: 'Versão', type: 'integer' }, { name: 'created_by', label: 'Criado por', type: 'integer' },
      { name: 'updated_by', label: 'Alterado por', type: 'integer' },
      { name: 'created_at', label: 'Criado em', type: 'datetime' }, { name: 'updated_at', label: 'Alterado em', type: 'datetime' },
    ],
  },
  creator_attributions: {
    key: 'creator_attributions', table: 'creator_attributions', label: 'Atribuições de creator', singular: 'Atribuição',
    labelFields: ['id'], internal: true, empresa: true, ops: READ_ONLY,
    fields: [
      { name: 'partnership_id', label: 'Parceria', type: 'integer' }, { name: 'order_id', label: 'Pedido', type: 'integer' },
      { name: 'created_at', label: 'Criado em', type: 'datetime' },
    ],
  },
  creator_commands: {
    key: 'creator_commands', table: 'creator_commands', label: 'Comandos de creator', singular: 'Comando',
    labelFields: ['idempotency_key'], internal: true, empresa: true, ops: READ_ONLY,
    fields: [
      { name: 'idempotency_key', label: 'Chave', type: 'text' }, { name: 'request_hash', label: 'Hash', type: 'text' },
      { name: 'entity', label: 'Entidade', type: 'text' }, { name: 'entity_id', label: 'Registro', type: 'integer' },
      { name: 'created_by', label: 'Criado por', type: 'integer' }, { name: 'created_at', label: 'Criado em', type: 'datetime' },
    ],
  },
  portal_acessos: {
    key: 'portal_acessos', table: 'portal_acessos', label: 'Acessos do portal', singular: 'Acesso', labelFields: ['id'], internal: true, ops: READ_ONLY,
    fields: [
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes' }, { name: 'token_hash', label: 'Token', type: 'text', unique: true },
      { name: 'expira_em', label: 'Expira em', type: 'datetime' }, { name: 'revogado_em', label: 'Revogado em', type: 'datetime' },
      { name: 'ultimo_acesso_em', label: 'Último acesso', type: 'datetime' }, { name: 'acessos', label: 'Acessos', type: 'integer' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
  },
  cotacao_decisoes: {
    key: 'cotacao_decisoes', table: 'cotacao_decisoes', label: 'Decisões de cotação', singular: 'Decisão', labelFields: ['id'], internal: true, ops: READ_ONLY,
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas' }, { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes' },
      { name: 'decisao', label: 'Decisão', type: 'text' }, { name: 'responsavel', label: 'Responsável', type: 'text' },
      { name: 'mensagem', label: 'Mensagem', type: 'text' }, { name: 'proposta_hash', label: 'Hash', type: 'text' },
      { name: 'ip', label: 'IP', type: 'text' }, { name: 'user_agent', label: 'Navegador', type: 'text' }, { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
  },
  catalogo_compartilhamentos: {
    key: 'catalogo_compartilhamentos', table: 'catalogo_compartilhamentos', label: 'Compartilhamentos de catálogo', singular: 'Compartilhamento',
    labelFields: ['id'], internal: true, ops: READ_ONLY,
    fields: [
      { name: 'catalogo_id', label: 'Catálogo', type: 'ref', ref: 'catalogos' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes' },
      { name: 'usuario_id', label: 'Vendedor', type: 'ref', ref: 'usuarios' },
      { name: 'token_hash', label: 'Token', type: 'text', unique: true },
      { name: 'canal', label: 'Canal', type: 'text' },
      { name: 'expira_em', label: 'Expira em', type: 'datetime' },
      { name: 'revogado_em', label: 'Revogado em', type: 'datetime' },
      { name: 'primeiro_acesso_em', label: 'Primeiro acesso', type: 'datetime' },
      { name: 'ultimo_acesso_em', label: 'Último acesso', type: 'datetime' },
      { name: 'acessos', label: 'Acessos', type: 'integer' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
  },
  catalogo_eventos: {
    key: 'catalogo_eventos', table: 'catalogo_eventos', label: 'Eventos de catálogo', singular: 'Evento',
    labelFields: ['id'], internal: true, ops: READ_ONLY,
    fields: [
      { name: 'compartilhamento_id', label: 'Compartilhamento', type: 'ref', ref: 'catalogo_compartilhamentos' },
      { name: 'catalogo_id', label: 'Catálogo', type: 'ref', ref: 'catalogos' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'pedido_id', label: 'Pedido', type: 'ref', ref: 'vendas' },
      { name: 'valor', label: 'Valor', type: 'money' },
      { name: 'tipo', label: 'Tipo', type: 'text' },
      // `catalogo_eventos.dados` é JSONB (db/schema.sql). O ERP-01 mostrou o
      // custo de declarar texto sobre coluna JSONB: o domínio lê estrutura, o
      // recurso anunciava string. Aqui o campo é só leitura (recurso interno),
      // então o tipo acompanha a coluna sem efeito de interface.
      { name: 'dados', label: 'Dados', type: 'json' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
  },
  // ----------------------------------------------------------------
  // Interno — anexos (fotos). Manipulado por uploads.ts, não pela API genérica.
  // ----------------------------------------------------------------
  arquivos: {
    key: 'arquivos',
    table: 'arquivos',
    label: 'Arquivos',
    singular: 'Arquivo',
    labelFields: ['nome'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'recurso', label: 'Recurso', type: 'text' },
      { name: 'registro_id', label: 'Registro', type: 'integer' },
      { name: 'nome', label: 'Nome', type: 'text' },
      { name: 'mime', label: 'Tipo', type: 'text' },
      { name: 'tamanho_bytes', label: 'Tamanho', type: 'integer' },
      { name: 'url', label: 'URL', type: 'text' },
      { name: 'thumb_url', label: 'Miniatura', type: 'text' },
      { name: 'externo_id', label: 'ID externo', type: 'text' },
      { name: 'dados', label: 'Dados', type: 'text' },
      { name: 'thumb', label: 'Thumb', type: 'text' },
      { name: 'token', label: 'Token', type: 'text' },
      { name: 'principal', label: 'Principal', type: 'boolean', default: false },
      { name: 'ordem', label: 'Ordem', type: 'integer', default: 0 },
      // STOREFRONT ENTERPRISE — galeria: texto alternativo, ativação e mídia
      // opcional por variação (tamanho). Fotos antigas ficam ativas e sem
      // variação: continuam sendo o fallback do produto.
      { name: 'alt_text', label: 'Texto alternativo', type: 'text', maxLength: 180 },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      { name: 'variante_id', label: 'Variação', type: 'integer' },
      { name: 'criado_por', label: 'Criado por', type: 'integer' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'ordem', dir: 'asc' },
  },

  // ----------------------------------------------------------------
  // Configurações
  // ----------------------------------------------------------------
  usuarios: {
    key: 'usuarios',
    table: 'usuarios',
    label: 'Usuários',
    singular: 'Usuário',
    labelFields: ['nome'],
    adminOnly: true,
    ops: ALL_OPS,
    notice:
      'Senhas protegidas por hash Argon2id (irreversível) — nunca exibidas nem recuperáveis. Novos usuários recebem um CONVITE por e-mail para definir a própria senha; o administrador pode gerar uma senha temporária de exibição única. Desative em vez de excluir: a exclusão definitiva só é permitida para contas que nunca foram usadas.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'email', label: 'E-mail', type: 'email', required: true, unique: true, search: true, maxLength: 160, hint: 'Usado para o login e para o convite de acesso.' },
      // Coluna de domínio persistida, mas nunca escolhida no formulário:
      // a empresa padrão da conta é carimbada pelo servidor na criação.
      { name: 'empresa_id', label: 'Empresa padrão', type: 'integer', readonly: true, form: false, list: false },
      { name: 'perfil', label: 'Perfil', type: 'select', required: true, options: PERFIS, default: 'operador', hint: 'Administrador: tudo (com MFA obrigatório). Gerente: tudo, exceto usuários. Operador: não exclui registros.' },
      { name: 'portal_representante', label: 'Acesso exclusivo ao Portal do Representante', type: 'boolean', default: false, section: 'Acesso comercial', hint: 'Habilite somente para usuário operador vinculado a um representante ativo na mesma empresa. A conta ficará restrita às rotas do portal.' },
      { name: 'cargo', label: 'Cargo / função', type: 'text', search: true, maxLength: 80, section: 'Dados profissionais', placeholder: 'Ex.: Vendedora, Estoquista, Costureira...', hint: 'Função da pessoa na empresa (aparece na ficha do usuário).' },
      { name: 'departamento', label: 'Departamento', type: 'text', search: true, maxLength: 60, section: 'Dados profissionais', placeholder: 'Ex.: Vendas, Estoque, Produção, Financeiro...' },
      { name: 'telefone', label: 'Telefone / WhatsApp', type: 'phone', maxLength: 20, section: 'Dados profissionais', list: false },
      { name: 'observacoes', label: 'Observações internas', type: 'textarea', maxLength: 1000, list: false, wide: true, section: 'Dados profissionais', hint: 'Visível apenas para administradores. Ex.: turno, loja, responsável pela contratação.' },
      { name: 'acesso_expira_em', label: 'Acesso expira em', type: 'datetime', list: false, section: 'Ciclo de vida', hint: 'Opcional: para acessos temporários (ex.: freelancer, safra). Vazio = sem expiração. Expirado bloqueia o login.' },
      { name: 'perm_catalogos', label: 'Gerenciar catálogos', type: 'select', default: 'herdar', section: 'Permissões comerciais', options: [{ value: 'herdar', label: 'Herdar do perfil' }, { value: 'permitir', label: 'Permitir' }, { value: 'negar', label: 'Negar' }] },
      { name: 'perm_compartilhar', label: 'Compartilhar catálogos', type: 'select', default: 'herdar', section: 'Permissões comerciais', options: [{ value: 'herdar', label: 'Herdar do perfil' }, { value: 'permitir', label: 'Permitir' }, { value: 'negar', label: 'Negar' }] },
      { name: 'perm_metricas', label: 'Ver métricas comerciais', type: 'select', default: 'herdar', section: 'Permissões comerciais', options: [{ value: 'herdar', label: 'Herdar do perfil' }, { value: 'permitir', label: 'Permitir' }, { value: 'negar', label: 'Negar' }] },
      { name: 'perm_politicas', label: 'Gerenciar políticas', type: 'select', default: 'herdar', section: 'Permissões comerciais', options: [{ value: 'herdar', label: 'Herdar do perfil' }, { value: 'permitir', label: 'Permitir' }, { value: 'negar', label: 'Negar' }] },
      { name: 'perm_aprovar', label: 'Aprovar exceções', type: 'select', default: 'herdar', section: 'Permissões comerciais', options: [{ value: 'herdar', label: 'Herdar do perfil' }, { value: 'permitir', label: 'Permitir' }, { value: 'negar', label: 'Negar' }] },
      { name: 'perm_preco_tabela', label: 'Alterar preço de tabela na venda', type: 'select', default: 'herdar', section: 'Permissões comerciais', hint: 'Dentro da venda, só o administrador ou quem tiver "Permitir" altera o preço de tabela. "Herdar" não libera.' },
      { name: 'desconto_max_pct', label: 'Desconto máximo (%)', type: 'percent', min: 0, max: 100, section: 'Alçadas comerciais', hint: 'Vazio usa o padrão do perfil.' },
      { name: 'venda_sem_aprovacao_ate', label: 'Venda sem aprovação até', type: 'money', min: 0, section: 'Alçadas comerciais', hint: 'Acima deste valor exige aprovação.' },
      { ...ativo, hint: 'Usuários inativos não conseguem entrar. Ao desativar, informe o motivo e as sessões ativas são encerradas na hora.' },
      {
        name: 'status_conta',
        label: 'Status',
        type: 'select',
        virtual: true,
        list: true,
        form: false,
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'convite_pendente', label: 'Convite pendente', tone: 'blue' },
          { value: 'convite_expirado', label: 'Convite expirado', tone: 'amber' },
          { value: 'provisoria', label: 'Senha provisória', tone: 'amber' },
          { value: 'bloqueado', label: 'Bloqueado', tone: 'red' },
          { value: 'expirado', label: 'Acesso expirado', tone: 'red' },
          { value: 'inativo', label: 'Desativado', tone: 'slate' },
        ],
        hint: 'Situação consolidada da conta (calculada pelo servidor).',
      },
      {
        name: 'senha_status',
        label: 'Acesso',
        type: 'select',
        virtual: true,
        list: true,
        form: false,
        options: [
          { value: 'propria', label: 'Definida pelo usuário', tone: 'green' },
          { value: 'provisoria', label: 'Provisória — troca pendente', tone: 'amber' },
          { value: 'convite_pendente', label: 'Convite pendente', tone: 'blue' },
        ],
        hint: 'A senha real nunca é exibida: é gravada em hash Argon2id (irreversível), igual ao login.',
      },
      { name: 'convite_expira_em', label: 'Convite expira em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'trocar_senha', label: 'Trocar senha no próximo acesso', type: 'boolean', default: false, list: false, hint: 'Ao marcar, o usuário é obrigado a definir uma senha nova no primeiro acesso.' },
      { name: 'mfa_ativado_em', label: 'MFA ativado em', type: 'datetime', readonly: true, form: false, list: false, hint: 'Autenticação em dois fatores (TOTP) — obrigatória para administradores.' },
      { name: 'senha_definida_em', label: 'Senha definida em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'ultimo_login', label: 'Último acesso', type: 'datetime', readonly: true, form: false },
      { name: 'ultimo_ip', label: 'Último IP', type: 'text', readonly: true, form: false, list: false },
      { name: 'tentativas_falhas', label: 'Tentativas falhas', type: 'integer', readonly: true, form: false, list: false, hint: 'Falhas de senha consecutivas (zera a cada login com sucesso).' },
      { name: 'ultimo_falha_em', label: 'Última falha em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'bloqueado_ate', label: 'Bloqueado até', type: 'datetime', readonly: true, form: false, list: false, hint: 'Bloqueio temporário por excesso de tentativas. Use "Desbloquear" na ficha do usuário.' },
      { name: 'motivo_bloqueio', label: 'Motivo do bloqueio', type: 'text', readonly: true, form: false, list: false },
      { name: 'bloqueio_manual', label: 'Bloqueio manual', type: 'boolean', readonly: true, form: false, list: false, hint: 'Bloqueio aplicado pelo administrador (sem prazo). Use "Desbloquear" na ficha do usuário.' },
      { name: 'criado_por', label: 'Criado por (id)', type: 'integer', readonly: true, form: false, list: false },
      { name: 'desativado_por', label: 'Desativado por', type: 'text', readonly: true, form: false, list: false },
      { name: 'desativado_em', label: 'Desativado em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'desativado_motivo', label: 'Motivo da desativação', type: 'text', readonly: true, form: false, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  auditoria: {
    key: 'auditoria',
    // MULTIEMPRESA (Etapa 2.1): o feed filtra pela empresa ativa via
    // aplicarFiltroEmpresa; consolidação segue o privilégio existente.
    empresa: true,
    table: 'auditoria',
    label: 'Auditoria',
    singular: 'Evento',
    labelFields: ['acao', 'recurso'],
    adminOnly: true,
    ops: READ_ONLY,
    notice: 'Registro automático de tudo que é incluído, alterado ou excluído no sistema, e de quem fez.',
    fields: [
      { name: 'data', label: 'Data/hora', type: 'datetime', readonly: true },
      // Somente leitura: carimbada pelo servidor no momento do evento.
      { name: 'empresa_id', label: 'Empresa', type: 'ref', ref: 'empresas', readonly: true },
      { name: 'usuario_id', label: 'ID do usuário', type: 'integer', readonly: true, list: false, form: false },
      { name: 'usuario', label: 'Usuário', type: 'text', readonly: true, search: true },
      {
        name: 'acao',
        label: 'Ação',
        type: 'select',
        readonly: true,
        options: [
          { value: 'criar', label: 'Inclusão', tone: 'green' },
          { value: 'editar', label: 'Alteração', tone: 'blue' },
          { value: 'excluir', label: 'Exclusão', tone: 'red' },
          { value: 'login', label: 'Login', tone: 'slate' },
          { value: 'login_falha', label: 'Login (falha)', tone: 'red' },
          { value: 'senha', label: 'Troca de senha', tone: 'amber' },
          { value: 'mfa', label: 'MFA (2FA)', tone: 'blue' },
          { value: 'seguranca', label: 'Segurança', tone: 'red' },
          { value: 'bloqueio', label: 'Bloqueio de acesso', tone: 'red' },
          { value: 'convite', label: 'Convite de acesso', tone: 'green' },
          { value: 'importar', label: 'Importação', tone: 'blue' },
          { value: 'exportar', label: 'Exportação', tone: 'blue' },
          { value: 'ajuste', label: 'Ajuste de estoque', tone: 'amber' },
          { value: 'estornar', label: 'Estorno', tone: 'amber' },
          { value: 'imprimir', label: 'Impressão', tone: 'blue' },
        ],
      },
      { name: 'recurso', label: 'Módulo', type: 'text', readonly: true, search: true },
      { name: 'registro_id', label: 'Registro', type: 'integer', readonly: true },
      { name: 'descricao', label: 'Descrição', type: 'text', readonly: true, search: true, wide: true },
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Cadastros
  // ----------------------------------------------------------------
  // Supply chain — LOTE físico (rastreabilidade ponta a ponta). O saldo do lote
  // é DERIVADO das movimentações; não há coluna de saldo aqui.
  lotes: {
    key: 'lotes',
    empresa: true,
    table: 'lotes',
    label: 'Lotes',
    singular: 'Lote',
    labelFields: ['codigo'],
    ops: { create: true, update: true, delete: false },
    notice:
      'Lote físico (código do fornecedor + validade). É opcional: produto/insumo sem lote continua funcionando. O saldo do lote é a soma das movimentações — nunca um saldo gravado. Lote em uso não é excluído, é desativado.',
    fields: [
      { name: 'codigo', label: 'Código do lote', type: 'text', required: true, search: true, maxLength: 60, placeholder: 'Ex.: L2026-07, lote do fornecedor' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', search: true, hint: 'Informe produto OU insumo — nunca os dois.' },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', search: true },
      { name: 'fornecedor_id', label: 'Fornecedor de origem', type: 'ref', ref: 'fornecedores', search: true },
      { name: 'fabricacao', label: 'Fabricação', type: 'date', list: false },
      { name: 'validade', label: 'Validade', type: 'date' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ativo,
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      ...auditFields,
    ],
    filterFields: ['produto_id', 'insumo_id', 'fornecedor_id', 'ativo'],
    orderBy: { field: 'id', dir: 'desc' },
  },
  locais: {
    key: 'locais',
    empresa: true,
    table: 'locais',
    label: 'Locais de estoque',
    singular: 'Local',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice: 'Locais onde o estoque fica guardado (loja, expedição, facção). Marque um deles como Local padrão — ele vira a origem padrão das movimentações (entrada/saída/transferência) e do Estoque Físico. Gestão livre: o administrador pode incluir, alterar e excluir um local mesmo que ele já esteja em uso — ao renomear, o novo nome é propagado para saldos, movimentações e inventários; ao excluir, o histórico permanece com o nome do local.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 60, placeholder: 'loja, expedição, facção...', hint: 'Nomes podem se repetir em empresas diferentes; dentro da empresa o nome é único. Pode ser alterado mesmo com o local em uso (decisão do administrador).' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'loja',
        options: [
          { value: 'loja', label: 'Loja', tone: 'green' },
          { value: 'expedicao', label: 'Expedição', tone: 'amber' },
          { value: 'faccao', label: 'Facção', tone: 'slate' },
        ],
      },
      {
        name: 'nivel_wms', label: 'Nível de endereçamento', type: 'select', default: 'local',
        options: [
          { value: 'local', label: 'Local sem hierarquia' },
          { value: 'armazem', label: 'Armazém' },
          { value: 'zona', label: 'Zona' },
          { value: 'endereco', label: 'Endereço / bin' },
        ],
        hint: 'Endereçamento no próprio cadastro de locais; não cria outro saldo de estoque.',
      },
      { name: 'local_pai_id', label: 'Local pai', type: 'ref', ref: 'locais', list: false,
        hint: 'Zona exige um armazém; endereço exige uma zona da mesma empresa.' },
      {
        name: 'padrao',
        label: 'Local padrão',
        type: 'boolean',
        default: false,
        hint: 'Marque para usar este local como origem padrão das movimentações. Somente um local pode ser o padrão (ao marcar um novo, o anterior é desmarcado automaticamente).',
      },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    mock: [
      { id: 1, nome: 'loja', tipo: 'loja', ativo: true, padrao: true },
      { id: 2, nome: 'expedicao', tipo: 'expedicao', ativo: true, padrao: false },
      { id: 3, nome: 'faccao', tipo: 'faccao', ativo: true, padrao: false },
    ],
  },

  // MOTOR ANALÍTICO 1. MEU NEGÓCIOS (migration 0016) — empresas e alíquotas.
  // As vendas multicanal (`sales`) pertencem a uma empresa; os relatórios de
  // BI filtram por empresa_id. A BROBOND é a empresa padrão (id 1), criada
  // pela migration e espelhada no modo demonstração.
  empresas: {
    key: 'empresas',
    table: 'empresas',
    label: 'Empresas',
    singular: 'Empresa',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // ERP-07: administrar empresas é ato de ADMINISTRADOR, como usuários e
    // auditoria. Até aqui o CRUD genérico de `empresas` não tinha alçada
    // nenhuma: qualquer gerente (ou operador, para incluir/alterar) criava,
    // renomeava, desativava ou excluía empresa pela API, e o menu nem expunha
    // o recurso (o `audit:menu` não o sinalizava — ponto cego do P2-05). A
    // troca da empresa ativa da sessão continua em `/api/empresas/ativa`, que
    // é outro caminho e não passa por este recurso.
    adminOnly: true,
    notice:
      'Empresas do grupo para o motor analítico 1. MEU NEGÓCIOS: cada venda multicanal pertence a uma empresa e os relatórios de BI (margem, curva ABC, dashboard) filtram por ela. A BROBOND (id 1) é a empresa padrão e NÃO pode ser excluída — no máximo desativada, e só por administrador. Empresa com usuários ou dados vinculados também não é excluída: desative em vez de excluir.',
    fields: [
      // Sem `unique`: o banco nunca teve índice único em empresas.nome (a
      // declaração só valia no modo memória, que recusava nomes que o
      // PostgreSQL aceita). Duas empresas do grupo podem ter o mesmo rótulo.
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'BROBOND' },
      { name: 'razao_social', label: 'Razão social', type: 'text', maxLength: 140, list: false, wide: true },
      { name: 'nome_fantasia', label: 'Nome fantasia', type: 'text', maxLength: 140, list: false },
      { name: 'cnpj', label: 'CNPJ', type: 'document', documento: 'cnpj', maxLength: 20, list: false, placeholder: '00.000.000/0000-00' },
      { name: 'ie', label: 'Inscrição estadual', type: 'text', maxLength: 30, list: false, section: 'Fiscal' },
      { name: 'im', label: 'Inscrição municipal', type: 'text', maxLength: 30, list: false, section: 'Fiscal' },
      {
        name: 'crt', label: 'Regime tributário (CRT)', type: 'select', list: false, section: 'Fiscal',
        options: [
          { value: '1', label: '1 — Simples Nacional' },
          { value: '2', label: '2 — Simples Nacional, excesso de sublimite' },
          { value: '3', label: '3 — Regime normal' },
        ],
        hint: 'Define se a NF-e sai com CSOSN (Simples) ou CST de ICMS (normal).',
      },
      ...camposEndereco(),
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 20, list: false, section: 'Contato' },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160, list: false, section: 'Contato' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    mock: [{ id: 1, nome: 'BROBOND', razao_social: 'BROBOND CONFECÇÕES LTDA', ativo: true }],
  },

  // Alíquotas de imposto por NCM — alimentam o cálculo de lucro bruto real
  // (imposto = Σ subtotal do item × alíquota do NCM do produto).
  impostos_ncm: {
    key: 'impostos_ncm',
    table: 'impostos_ncm',
    label: 'Alíquotas por NCM',
    singular: 'Alíquota NCM',
    labelFields: ['ncm'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Alíquotas usadas pelo motor 1. MEU NEGÓCIOS para calcular os impostos de cada venda: a chave é o NCM do produto (apenas dígitos). Cadastre o NCM completo (8 dígitos, ex.: 61091000), um prefixo (6 ou 4 ou 2 dígitos, ex.: 6109 ou 61) ou DEIXE VAZIO para definir a alíquota padrão dos NCMs não cadastrados. O motor aplica sempre a chave mais longa que casa com o NCM do produto; sem nenhuma, o imposto é 0%.',
    fields: [
      {
        name: 'ncm',
        label: 'NCM (chave)',
        type: 'text',
        maxLength: 8,
        unique: true,
        search: true,
        pattern: '^(|[0-9]{2,8})$',
        patternMessage: 'NCM inválido: use apenas dígitos (2 a 8) ou deixe vazio para a alíquota padrão.',
        placeholder: '61091000, 6109, 61... (vazio = padrão)',
        hint: 'Chave de casamento com o NCM do produto. Vazio = alíquota padrão para NCMs sem cadastro.',
      },
      { name: 'descricao', label: 'Descrição', type: 'text', maxLength: 120, placeholder: 'Camisetas de malha de algodão — carga tributária' },
      { name: 'aliquota_pct', label: 'Alíquota (%)', type: 'percent', required: true, min: 0, max: 100, default: 0, hint: 'Percentual aplicado sobre o subtotal de cada item com este NCM.' },
      ...auditFields,
    ],
    orderBy: { field: 'ncm', dir: 'asc' },
  },

  // MULTIEMPRESA — empresas que cada usuário pode acessar. Interno: a
  // concessão é administrada pelos endpoints /api/empresas/*, não por CRUD
  // genérico (conceder empresa é decisão de segurança, não de cadastro).
  usuario_empresas: {
    key: 'usuario_empresas',
    table: 'usuario_empresas',
    label: 'Acesso a empresas',
    singular: 'Acesso a empresa',
    labelFields: ['id'],
    internal: true,
    ops: ALL_OPS,
    adminOnly: true,
    fields: [
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios', required: true },
      { name: 'empresa_id', label: 'Empresa', type: 'ref', ref: 'empresas', required: true },
      { name: 'limite_aprovacao_compra', label: 'Alçada de compra', type: 'money', min: 0, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },

  tamanhos: {
    key: 'tamanhos',
    table: 'tamanhos',
    label: 'Tamanhos / Grade',
    singular: 'Tamanho',
    labelFields: ['codigo'],
    ops: ALL_OPS,
    // SEC-04/P1-01: catálogo compartilhado (global). Leitura aberta; escrita gerente+.
    minPerfilEscrita: 'gerente',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, unique: true, search: true, maxLength: 10, placeholder: 'PP, P, M, G, GG...' },
      { name: 'descricao', label: 'Descrição', type: 'text', search: true, maxLength: 60 },
      { name: 'ordem', label: 'Ordem na grade', type: 'integer', min: 0, default: 0, hint: 'Define a sequência (PP=1, P=2, M=3...).' },
      ...auditFields,
    ],
    orderBy: { field: 'ordem', dir: 'asc' },
    mock: [
      { id: 1, codigo: 'PP', descricao: 'Extra pequeno', ordem: 1 },
      { id: 2, codigo: 'P', descricao: 'Pequeno', ordem: 2 },
      { id: 3, codigo: 'M', descricao: 'Médio', ordem: 3 },
      { id: 4, codigo: 'G', descricao: 'Grande', ordem: 4 },
      { id: 5, codigo: 'GG', descricao: 'Extra grande', ordem: 5 },
      { id: 6, codigo: '36', descricao: 'Calça/Bermuda', ordem: 10 },
      { id: 7, codigo: '38', descricao: 'Calça/Bermuda', ordem: 11 },
      { id: 8, codigo: '40', descricao: 'Calça/Bermuda', ordem: 12 },
      { id: 9, codigo: '42', descricao: 'Calça/Bermuda', ordem: 13 },
      { id: 10, codigo: '44', descricao: 'Calça/Bermuda', ordem: 14 },
      { id: 11, codigo: '46', descricao: 'Calça/Bermuda', ordem: 15 },
      { id: 12, codigo: '48', descricao: 'Calça/Bermuda', ordem: 16 },
      { id: 13, codigo: 'Único', descricao: 'Tamanho único', ordem: 20 },
    ],
  },

  grades: {
    key: 'grades',
    table: 'grades',
    label: 'Grades',
    singular: 'Grade',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // SEC-04/P1-01: catálogo compartilhado (global). Leitura aberta; escrita gerente+.
    minPerfilEscrita: 'gerente',
    notice:
      'Uma grade é um conjunto nomeado de tamanhos na ordem correta (ex.: Camiseta PP–GG, Calça 36–48, Calçado 34–44). Vincule a grade à categoria (padrão) ou diretamente ao produto para que o estoque mostre apenas os tamanhos daquele tipo de peça.',
    // Padrão LISTA → PÁGINA do BROBOND ERP: a inclusão e a edição vivem em
    // /grades/novo e /grades/:id/editar (rotas no cliente, registradas em
    // client/src/modules.ts › FORM_DIRETO). NÃO existe modal/drawer para este
    // cadastro: a relação ordenada grade × tamanho (`grade_tamanhos`) é editada
    // na página, com a ordem explícita. O contrato continua o mesmo
    // (POST/PUT /api/grades com nome, descricao, instrucoes_medidas, ativo e
    // `tamanhos` = ids na ordem desejada) e o servidor segue sendo a autoridade
    // (RBAC gerente+ e validatePayload).
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, unique: true, search: true, maxLength: 60, placeholder: 'Camiseta PP-GG, Calça 36-48...' },
      { name: 'tamanhos', label: 'Tamanhos', type: 'multiref', ref: 'tamanhos', virtual: true, required: true, list: true, wide: true, hint: 'Marque os tamanhos desta grade, na ordem em que devem aparecer. Reordene marcando na sequência desejada.' },
      { name: 'descricao', label: 'Descrição', type: 'text', search: true, maxLength: 160 },
      {
        name: 'instrucoes_medidas',
        label: 'Instruções de medição (para o cliente)',
        type: 'textarea',
        list: false,
        wide: true,
        maxLength: 600,
        placeholder: 'Ex.: Meça a peça sobre uma superfície plana, sem esticar. Tolerância de ±1 cm.',
        hint: 'Aparece abaixo da tabela de medidas no catálogo público, no detalhe do produto e na impressão. Explique como a peça foi medida e a tolerância.',
      },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM, no servidor: status (o recorte Todas/Ativas/Inativas
    // usa o mesmo contrato `f.ativo` dos demais recursos — nenhum SQL novo).
    filterFields: ['ativo'],
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todas' },
          { value: 'true', label: 'Ativas' },
          { value: 'false', label: 'Inativas' },
        ],
      },
    ],
    // Coluna "Utilização": contagem REAL de produtos que usam a grade, recortada
    // pela empresa ativa (a grade é catálogo global; os produtos não). As
    // categorias que usam a grade como padrão são anotadas à parte
    // (`uso_categorias`, em services.ts) — as duas origens aparecem juntas.
    uso: { recurso: 'produtos', campo: 'grade_id', singular: 'produto', plural: 'produtos' },
    mock: [
      { id: 1, nome: 'Camiseta PP-GG', descricao: 'Malha e camisaria básica', ativo: true },
      { id: 2, nome: 'Calça 36-48', descricao: 'Jeans e sarja', ativo: true },
      { id: 3, nome: 'Bermuda 36-46', descricao: 'Bermudas e shorts', ativo: true },
    ],
  },

  // Interno — itens de uma grade (tamanhos vinculados, com ordem).
  grade_tamanhos: {
    key: 'grade_tamanhos',
    table: 'grade_tamanhos',
    label: 'Itens de grade',
    singular: 'Item de grade',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'grade_id', label: 'Grade', type: 'integer' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos', required: true },
      { name: 'ordem', label: 'Ordem', type: 'integer', min: 0, default: 0 },
    ],
    orderBy: { field: 'ordem', dir: 'asc' },
    mock: [
      { id: 1, grade_id: 1, tamanho_id: 1, ordem: 1 },
      { id: 2, grade_id: 1, tamanho_id: 2, ordem: 2 },
      { id: 3, grade_id: 1, tamanho_id: 3, ordem: 3 },
      { id: 4, grade_id: 1, tamanho_id: 4, ordem: 4 },
      { id: 5, grade_id: 1, tamanho_id: 5, ordem: 5 },
      { id: 6, grade_id: 2, tamanho_id: 6, ordem: 1 },
      { id: 7, grade_id: 2, tamanho_id: 7, ordem: 2 },
      { id: 8, grade_id: 2, tamanho_id: 8, ordem: 3 },
      { id: 9, grade_id: 2, tamanho_id: 9, ordem: 4 },
      { id: 10, grade_id: 2, tamanho_id: 10, ordem: 5 },
      { id: 11, grade_id: 2, tamanho_id: 11, ordem: 6 },
      { id: 12, grade_id: 2, tamanho_id: 12, ordem: 7 },
      { id: 13, grade_id: 3, tamanho_id: 6, ordem: 1 },
      { id: 14, grade_id: 3, tamanho_id: 7, ordem: 2 },
      { id: 15, grade_id: 3, tamanho_id: 8, ordem: 3 },
      { id: 16, grade_id: 3, tamanho_id: 9, ordem: 4 },
      { id: 17, grade_id: 3, tamanho_id: 10, ordem: 5 },
      { id: 18, grade_id: 3, tamanho_id: 11, ordem: 6 },
    ],
  },

  // Interno — tabela de medidas: colunas (medidas) e valores por tamanho.
  medidas: {
    key: 'medidas',
    table: 'medidas',
    label: 'Medidas da grade',
    singular: 'Medida',
    labelFields: ['nome'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'grade_id', label: 'Grade', type: 'integer' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, maxLength: 60, placeholder: 'Largura (A), Comprimento (B), Manga (C)...' },
      { name: 'unidade', label: 'Unidade', type: 'select', options: [{ value: 'cm', label: 'cm' }, { value: 'mm', label: 'mm' }, { value: 'pol', label: 'pol' }], default: 'cm' },
      { name: 'ordem', label: 'Ordem', type: 'integer', min: 0, default: 0 },
      ...auditFields,
    ],
    orderBy: { field: 'ordem', dir: 'asc' },
  },

  medida_valores: {
    key: 'medida_valores',
    table: 'medida_valores',
    label: 'Valores de medida',
    singular: 'Valor de medida',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'medida_id', label: 'Medida', type: 'integer' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos', required: true },
      { name: 'valor', label: 'Valor', type: 'number' },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true, list: false },
    ],
  },

  colecoes: {
    key: 'colecoes',
    empresa: true,
    table: 'colecoes',
    label: 'Coleções',
    singular: 'Coleção',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // RBAC PRESERVADO: `colecoes` é cadastro POR EMPRESA (empresa: true) e
    // sempre foi operável pelos perfis que já têm acesso ao catálogo. Não se
    // introduz `minPerfilEscrita` aqui — os catálogos GLOBAIS (categorias,
    // cores, grades, tamanhos) exigem gerente+ porque a nomenclatura deles vale
    // para todas as empresas; coleções são de cada empresa. A autoridade segue
    // no servidor (checkAccess): a UI apenas reflete.
    notice:
      'A coleção organiza o catálogo (ex.: Verão 2027). Uma coleção em uso pelos produtos NÃO é excluída — ela é DESATIVADA: sai das opções de novos cadastros, mas os produtos e o histórico continuam apontando para ela.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Verão 2027, Coleção Premium...' },
      {
        name: 'temporada',
        label: 'Temporada',
        type: 'select',
        options: [
          { value: 'Verão', label: 'Verão' },
          { value: 'Outono', label: 'Outono' },
          { value: 'Inverno', label: 'Inverno' },
          { value: 'Primavera', label: 'Primavera' },
          { value: 'Atemporal', label: 'Atemporal' },
        ],
      },
      { name: 'ano', label: 'Ano', type: 'integer', min: 2000, max: 2100 },
      ativo,
      ...auditFields,
    ],
    // Filtros da LISTAGEM (server-side, mesmo mecanismo dos demais recursos):
    // temporada e status — as duas perguntas que se faz ao revisar o catálogo.
    filterFields: ['temporada', 'ativo'],
    orderBy: { field: 'ano', dir: 'desc' },
    mock: [
      { id: 1, nome: 'Verão 2026', temporada: 'Verão', ano: 2026, ativo: true },
      { id: 2, nome: 'Inverno 2026', temporada: 'Inverno', ano: 2026, ativo: true },
    ],
  },

  fornecedores: {
    key: 'fornecedores',
    empresa: true,
    table: 'fornecedores',
    label: 'Fornecedores',
    singular: 'Fornecedor',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // RBAC PRESERVADO: `fornecedores` é cadastro POR EMPRESA (empresa: true),
    // operável pelos perfis que já têm acesso (sem `minPerfilEscrita` — isso é
    // do catálogo GLOBAL). A autoridade segue no servidor (checkAccess +
    // validatePayload): o operador lê/cria/edita, mas NÃO exclui; a UI apenas
    // reflete.
    // Padrão LISTA → PÁGINA do BROBOND ERP: a inclusão e a edição vivem em
    // /fornecedores/novo e /fornecedores/:id/editar (rotas no cliente,
    // registradas em client/src/modules.ts › FORM_DIRETO). NÃO existe
    // modal/drawer para este cadastro. O contrato continua o MESMO
    // (POST/PUT /api/fornecedores) e o servidor segue sendo a autoridade.
    notice:
      'Um fornecedor em uso por compras, insumos ou produtos NÃO é excluído — ele é DESATIVADO: sai das opções de novos cadastros, mas o histórico (compras, recebimentos, cotações) continua apontando para ele.',
    fields: [
      // ---------------- Identificação ----------------
      { name: 'nome', label: 'Razão social / Nome', type: 'text', required: true, search: true, maxLength: 160, wide: true, section: 'Identificação' },
      { name: 'pessoa', label: 'Tipo de pessoa', type: 'select', required: true, default: 'pj', options: PESSOA, section: 'Identificação' },
      { name: 'cnpj', label: 'CNPJ / CPF', type: 'document', search: true, maxLength: 20, section: 'Identificação', hint: 'O dígito verificador é conferido no cadastro — documento inválido é recusado pela SEFAZ na NF-e de entrada.' },
      { name: 'razao_social', label: 'Razão social', type: 'text', maxLength: 160, list: false, wide: true, search: true, section: 'Identificação' },
      { name: 'nome_fantasia', label: 'Nome fantasia', type: 'text', maxLength: 160, list: false, search: true, section: 'Identificação' },

      // ---------------- Fiscal (necessário na NF-e de entrada) ----------------
      { name: 'ie', label: 'Inscrição estadual', type: 'text', maxLength: 30, list: false, search: true, section: 'Fiscal' },
      { name: 'indicador_ie', label: 'Indicador de IE', type: 'select', required: true, default: '1', list: false, section: 'Fiscal', options: INDICADOR_IE },
      { name: 'im', label: 'Inscrição municipal', type: 'text', maxLength: 30, list: false, section: 'Fiscal' },

      ...camposEndereco(),

      // ---------------- Contato ----------------
      { name: 'contato', label: 'Pessoa de contato', type: 'text', maxLength: 80, search: true, section: 'Contato' },
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 20, search: true, section: 'Contato' },
      { name: 'whatsapp', label: 'WhatsApp', type: 'phone', maxLength: 20, list: false, search: true, section: 'Contato' },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160, search: true, section: 'Contato' },

      // ---------------- Homologação (COMPRAS 3.0) ----------------
      // O estado vive NO fornecedor — não existe cadastro paralelo de
      // "fornecedor homologado". A transição tem trilha própria
      // (`fornecedor_homologacao_eventos`) e regras no servidor.
      { name: 'homologacao_status', label: 'Homologação', type: 'select', required: true, default: 'pendente', options: HOMOLOGACAO_STATUS, section: 'Homologação', hint: 'Suspenso ou bloqueado não recebe pedido novo — o pedido em andamento continua.' },
      { name: 'homologacao_categoria', label: 'Categoria de fornecimento', type: 'select', options: HOMOLOGACAO_CATEGORIA, section: 'Homologação' },
      { name: 'homologacao_responsavel_id', label: 'Responsável pela homologação', type: 'ref', ref: 'usuarios', list: false, section: 'Homologação' },
      { name: 'homologado_em', label: 'Homologado em', type: 'datetime', readonly: true, form: false, list: false, section: 'Homologação' },
      { name: 'validade_documentos', label: 'Validade dos documentos', type: 'date', list: false, section: 'Homologação', hint: 'Data-limite da documentação do fornecedor. O sistema avisa antes de vencer — não bloqueia sozinho.' },
      { name: 'avaliacao_manual', label: 'Avaliação manual (0–5)', type: 'number', min: 0, max: 5, list: false, section: 'Homologação', hint: 'Nota do comprador. O desempenho calculado (prazo, atendimento, preço) é outro número e não se confunde com este.' },
      { name: 'homologacao_motivo', label: 'Motivo do status', type: 'textarea', maxLength: 500, list: false, wide: true, section: 'Homologação', hint: 'Obrigatório para suspender ou bloquear.' },

      // ---------------- Comercial ----------------
      { name: 'prazo_entrega_dias', label: 'Prazo de entrega (dias)', type: 'integer', min: 0, list: false, section: 'Comercial' },
      { name: 'condicao_pagamento', label: 'Condição de pagamento', type: 'text', maxLength: 60, list: false, section: 'Comercial', placeholder: '30/60/90 dias' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true, section: 'Comercial' },

      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM (server-side, mesmo mecanismo dos demais recursos):
    // tipo de pessoa, UF e status — as três perguntas que se faz ao revisar os
    // fornecedores. Todos os campos EXISTEM em `fornecedores`.
    filterFields: ['homologacao_status', 'pessoa', 'uf', 'ativo'],
    // Recorte de um clique acima da tabela — mesmo contrato `f.ativo` de Cores,
    // Grades e Insumos (nenhum SQL novo).
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todos' },
          { value: 'true', label: 'Ativos' },
          { value: 'false', label: 'Inativos' },
        ],
      },
    ],
    // Coluna "Utilização": quantos PEDIDOS DE COMPRA apontam para o fornecedor —
    // é o uso real do cadastro (o fornecedor existe para comprar dele). A
    // contagem é agregada no servidor, em lote, para a página inteira
    // (`countByColumn`, recortada pela empresa ativa — `compras` é tenantada).
    uso: { recurso: 'compras', campo: 'fornecedor_id', singular: 'compra', plural: 'compras' },
  },

  // Contatos adicionais do fornecedor (compras, financeiro, expedição).
  fornecedor_contatos: {
    key: 'fornecedor_contatos',
    table: 'fornecedor_contatos',
    label: 'Contatos do fornecedor',
    singular: 'Contato do fornecedor',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    internal: true,
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'cargo', label: 'Cargo / Setor', type: 'text', maxLength: 60 },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160 },
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 20 },
      { name: 'whatsapp', label: 'WhatsApp', type: 'phone', maxLength: 20 },
      { name: 'principal', label: 'Contato principal', type: 'boolean', default: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 1000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  /**
   * DOCUMENTOS DO FORNECEDOR (COMPRAS 3.0) — o que a homologação exige.
   *
   * Cada linha é um documento com número, emissão, validade e situação. O
   * vencimento NÃO é coluna: é comparação com `validade` na leitura, para não
   * existir status que envelhece no banco sem ninguém escrever.
   *
   * Cadastro POR EMPRESA, escrita aberta a quem já opera fornecedores (mesma
   * régua do cadastro-pai — não se cria restrição nova aqui).
   */
  fornecedor_documentos: {
    key: 'fornecedor_documentos',
    table: 'fornecedor_documentos',
    label: 'Documentos do fornecedor',
    singular: 'Documento do fornecedor',
    labelFields: ['tipo', 'numero'],
    empresa: true,
    ops: ALL_OPS,
    internal: true,
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      { name: 'tipo', label: 'Tipo de documento', type: 'select', required: true, options: DOCUMENTO_FORNECEDOR },
      { name: 'numero', label: 'Número', type: 'text', maxLength: 60, search: true },
      { name: 'emissao', label: 'Emissão', type: 'date', list: false },
      { name: 'validade', label: 'Validade', type: 'date', hint: 'Documento vencido aparece em vermelho na homologação — nenhum processo é bloqueado automaticamente por ele.' },
      { name: 'arquivo_ref', label: 'Arquivo / referência', type: 'text', maxLength: 240, list: false, hint: 'Link ou caminho do arquivo no repositório documental da empresa.' },
      {
        name: 'situacao', label: 'Situação', type: 'select', required: true, default: 'pendente',
        options: [
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'aprovado', label: 'Aprovado', tone: 'green' },
          { value: 'reprovado', label: 'Reprovado', tone: 'red' },
        ],
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 1000, list: false, wide: true },
      { name: 'validado_por', label: 'Validado por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'validado_em', label: 'Validado em', type: 'datetime', readonly: true, form: false, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'validade', dir: 'asc' },
  },

  /**
   * TRILHA DE HOMOLOGAÇÃO (COMPRAS 3.0) — append-only.
   *
   * Só o endpoint `POST /api/compras/fornecedores/:id/homologacao` escreve
   * aqui: a mudança de estado e o evento nascem na MESMA transação. Não há
   * edição nem exclusão — a pergunta "por que este fornecedor está bloqueado?"
   * tem resposta no histórico, não na memória de quem decidiu.
   */
  fornecedor_homologacao_eventos: {
    key: 'fornecedor_homologacao_eventos',
    table: 'fornecedor_homologacao_eventos',
    label: 'Histórico de homologação',
    singular: 'Evento de homologação',
    labelFields: ['status_novo'],
    empresa: true,
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      { name: 'status_anterior', label: 'De', type: 'select', options: HOMOLOGACAO_STATUS },
      { name: 'status_novo', label: 'Para', type: 'select', required: true, options: HOMOLOGACAO_STATUS },
      { name: 'motivo', label: 'Motivo', type: 'textarea', maxLength: 500, list: false, wide: true },
      { name: 'usuario_id', label: 'Por', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  /**
   * CATEGORIAS DE INSUMOS — agrupamento profissional da matéria-prima.
   *
   * Taxonomia PRÓPRIA do insumo (matéria-prima, aviamentos, identidade de
   * marca, embalagem...), separada do catálogo GLOBAL `categorias`, que é o
   * tipo de peça do PRODUTO ACABADO (camisa, calça). Misturar os dois faria a
   * lista de categorias de produto poluir os seletores de insumo e vice-versa.
   *
   * Cadastro POR EMPRESA (como `categorias_financeiras`), com UM nível de
   * categoria-pai opcional para agrupar sem inflar o cadastro. Escrita aberta a
   * quem já opera o cadastro de insumos (sem `minPerfilEscrita`): não se
   * introduz restrição nova onde o cadastro irmão não tem.
   */
  categorias_insumos: {
    key: 'categorias_insumos',
    empresa: true,
    table: 'categorias_insumos',
    label: 'Categorias de Insumos',
    singular: 'Categoria de insumo',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice: 'Agrupa a matéria-prima por natureza (matéria-prima, aviamentos, identidade de marca, embalagem...). Não confundir com as Categorias de produto.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 60, placeholder: 'Matéria-prima, Aviamentos, Embalagem...' },
      { name: 'descricao', label: 'Descrição', type: 'text', search: true, maxLength: 160, wide: true },
      { name: 'pai_id', label: 'Categoria-pai', type: 'ref', ref: 'categorias_insumos', search: true, list: false, hint: 'Agrupamento em dois níveis: ex. "Aviamentos" (pai) → "Linhas e Fios" (filha). Deixe vazio para categoria principal.' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['pai_id', 'ativo'],
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todos' },
          { value: 'true', label: 'Ativas' },
          { value: 'false', label: 'Inativas' },
        ],
      },
    ],
    // Utilização real: quantos insumos usam a categoria (agregado no servidor).
    uso: { recurso: 'insumos', campo: 'categoria_id', singular: 'insumo', plural: 'insumos' },
  },

  insumos: {
    key: 'insumos',
    empresa: true,
    table: 'insumos',
    label: 'Insumos',
    singular: 'Insumo',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // Padrão LISTA → PÁGINA do BROBOND ERP: a inclusão e a edição vivem em
    // /insumos/novo e /insumos/:id/editar (rotas no cliente, registradas em
    // client/src/modules.ts › FORM_DIRETO). NÃO existe modal/drawer para este
    // cadastro. O contrato continua o MESMO (POST/PUT /api/insumos com nome,
    // unidade, custo_medio, fornecedor_id e ativo) e o servidor segue sendo a
    // autoridade (RBAC + validatePayload).
    //
    // ATENÇÃO — a tabela `insumos` tem EXATAMENTE estas colunas: nome,
    // unidade, custo_medio, fornecedor_id, ativo, criado_em, atualizado_em
    // (db/schema.sql). NÃO existem `estoque_min`/`estoque_max`/`localizacao`
    // aqui: o saldo e o estoque mínimo vivem na tabela `estoque_insumos` (um
    // saldo por insumo, `estoque_min` — sem máximo). Por isso o formulário de
    // insumos NÃO tem seção de estoque nem campo de localização: seriam campos
    // inventados. O estoque mínimo continua editável no módulo "Estoque de
    // Insumos" (recurso `estoque_insumos`), como sempre.
    fields: [
      // IDENTIFICAÇÃO — o que a produção usa para achar o insumo.
      // `codigo_insumo` é o identificador operacional (único POR EMPRESA, mesmo
      // desenho de `produtos.sku`). Opcional: os registros existentes ficam sem
      // código e continuam válidos — nada é gerado automaticamente.
      { name: 'codigo_insumo', label: 'Código', type: 'text', uniqueEmpresa: true, search: true, maxLength: 40, placeholder: 'Ex.: INS-MAL-001', section: 'Identificação', hint: 'Identificador operacional do insumo. Único na empresa; pode ficar vazio.' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, wide: true, section: 'Identificação' },
      // Categoria de INSUMO (taxonomia própria, separada da categoria de produto).
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias_insumos', search: true, section: 'Identificação' },
      { name: 'unidade', label: 'Unidade', type: 'select', required: true, options: UNIDADES, default: 'un', section: 'Identificação' },
      // UNIDADE DE COMPRA (P3-04/0060): só é usada quando existe CONVERSÃO
      // DECLARADA em `unidade_conversoes`. Deixar vazio = compra na mesma
      // unidade de uso (o caso comum).
      {
        name: 'unidade_compra',
        label: 'Unidade de compra',
        type: 'select',
        options: UNIDADES,
        list: false,
        section: 'Identificação',
        hint: 'Como o insumo é comprado (rolo, caixa...). A conversão para a unidade de uso precisa estar declarada em Unidades de medida — o ERP não estima fator.',
      },
      ativo,
      // SUPRIMENTOS — o fornecedor principal do cadastro.
      { name: 'fornecedor_id', label: 'Fornecedor principal', type: 'ref', ref: 'fornecedores', search: true, section: 'Suprimentos' },
      // CUSTOS — referência inicial do cadastro. O custo médio REAL é formado
      // pelo recebimento de compras (custoRecebimento.ts); este valor é o ponto
      // de partida. Na PÁGINA de edição ele é apresentado como dado CALCULADO,
      // nunca como campo editável (a compra é quem manda depois da criação).
      { name: 'custo_medio', label: 'Custo médio', type: 'money', min: 0, default: 0, section: 'Custos', hint: 'Custo por unidade do insumo. É atualizado automaticamente quando uma compra é recebida — o valor aqui é a referência inicial do cadastro.' },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM (server-side, mesmo mecanismo dos demais recursos):
    // busca (código/nome), categoria, unidade, fornecedor e status — as
    // perguntas que se faz ao revisar o estoque de matéria-prima. Todos os
    // campos EXISTEM em `insumos`.
    filterFields: ['categoria_id', 'unidade', 'fornecedor_id', 'ativo'],
    // Recorte de um clique acima da tabela — mesmo contrato `f.ativo` de Cores
    // e Grades (nenhum SQL novo).
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todos' },
          { value: 'true', label: 'Ativos' },
          { value: 'false', label: 'Inativos' },
        ],
      },
    ],
    // Coluna "Utilização": quantas FICHAS TÉCNICAS consomem este insumo — é o
    // uso real do cadastro (o insumo entra no custo do produto por ela). A
    // contagem é agregada no servidor, em lote, para a página inteira.
    uso: { recurso: 'itens_ficha_tecnica', campo: 'insumo_id', singular: 'ficha técnica', plural: 'fichas técnicas' },
  },

  // REPRESENTANTES — vendedores/funcionários do ERP (a entidade oficial de
  // vendedor; NÃO existe outra). Cadastro POR EMPRESA no padrão
  // LISTA → PÁGINA (`/representantes`, `/representantes/novo`,
  // `/representantes/:id/editar` — ver client/src/modules.ts › FORM_DIRETO),
  // nunca em modal/drawer.
  //
  // O formulário é agrupado pelas SEÇÕES reais do recurso (o `RecordForm` as
  // renderiza na ordem em que aparecem): Identificação · Comercial ·
  // Acesso ao ERP · Contato · Situação profissional.
  representantes: {
    key: 'representantes',
    empresa: true,
    table: 'representantes',
    label: 'Representantes',
    singular: 'Representante',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'Representante com histórico (vendas, clientes, propostas, comissões, metas, equipe ou carteira) NÃO é excluído — ele é DESATIVADO/desligado. Desativar não apaga venda, carteira, meta nem comissão: a verdade histórica permanece.',
    fields: [
      // ---------------- Identificação ----------------
      {
        name: 'codigo',
        label: 'Código',
        type: 'text',
        search: true,
        uniqueEmpresa: true,
        maxLength: 24,
        section: 'Identificação',
        placeholder: 'REP00001',
        hint: 'Identificador COMERCIAL legível, único por empresa (índice uq_representantes_empresa_codigo). Separado do id técnico e preservado no histórico. Em branco, o servidor gera o próximo código.',
      },
      {
        name: 'tipo_pessoa',
        label: 'Tipo de pessoa',
        type: 'select',
        default: 'PF',
        section: 'Identificação',
        options: [
          { value: 'PF', label: 'Pessoa física (CPF)', tone: 'blue' },
          { value: 'PJ', label: 'Pessoa jurídica (CNPJ)', tone: 'slate' },
        ],
        hint: 'Define QUAL documento vale: PF usa CPF; PJ usa CNPJ. Nunca se exige os dois.',
      },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, wide: true, section: 'Identificação' },
      {
        name: 'razao_social',
        label: 'Razão social',
        type: 'text',
        search: true,
        maxLength: 160,
        section: 'Identificação',
        hint: 'Pessoa jurídica: razão social do CNPJ. Para PF, o nome civil continua sendo o nome.',
      },
      { name: 'nome_fantasia', label: 'Nome fantasia', type: 'text', search: true, maxLength: 160, section: 'Identificação' },
      {
        name: 'cpf',
        label: 'CPF',
        type: 'document',
        documento: 'cpf',
        search: true,
        maxLength: 14,
        section: 'Identificação',
        hint: 'CPF único por empresa (índice uq_representantes_cpf_empresa). O dígito verificador é conferido no servidor e o valor é gravado sem máscara.',
      },
      {
        name: 'cnpj',
        label: 'CNPJ',
        type: 'document',
        documento: 'cnpj',
        search: true,
        maxLength: 18,
        section: 'Identificação',
        hint: 'CNPJ único por empresa (índice uq_representantes_cnpj_empresa). O dígito verificador é conferido no servidor. Exigido somente para pessoa jurídica.',
      },
      { name: 'data_nascimento', label: 'Data de nascimento', type: 'date', list: false, section: 'Identificação' },

      // ---------------- Dados profissionais ----------------
      {
        name: 'tipo_representante',
        label: 'Tipo de representante',
        type: 'select',
        default: 'REPRESENTANTE_COMERCIAL',
        section: 'Dados profissionais',
        options: [
          { value: 'INTERNO', label: 'Interno', tone: 'slate' },
          { value: 'EXTERNO', label: 'Externo', tone: 'blue' },
          { value: 'REPRESENTANTE_COMERCIAL', label: 'Representante comercial', tone: 'blue' },
          { value: 'SUPERVISOR', label: 'Supervisor', tone: 'amber' },
          { value: 'COORDENADOR', label: 'Coordenador', tone: 'amber' },
          { value: 'GERENTE', label: 'Gerente', tone: 'green' },
          { value: 'PARCEIRO', label: 'Parceiro', tone: 'green' },
          { value: 'TERCEIRIZADO', label: 'Terceirizado', tone: 'slate' },
        ],
        hint: 'PAPEL comercial. O cargo continua sendo a informação funcional — um não substitui o outro.',
      },
      {
        name: 'cargo',
        label: 'Cargo',
        type: 'text',
        maxLength: 60,
        search: true,
        section: 'Dados profissionais',
        placeholder: 'Vendedor, Representante, Gerente comercial...',
      },
      { name: 'registro_profissional', label: 'Registro profissional', type: 'text', maxLength: 40, search: true, section: 'Dados profissionais' },
      {
        name: 'orgao_registro',
        label: 'Órgão do registro',
        type: 'text',
        maxLength: 40,
        section: 'Dados profissionais',
        placeholder: 'CORE, CRC, OAB...',
        hint: 'Opcional: só preencha quando a atividade exigir registro (ex.: CORE para representante comercial).',
      },
      { name: 'admissao', label: 'Admissão', type: 'date', list: false, section: 'Dados profissionais' },
      {
        name: 'desligamento',
        label: 'Desligamento',
        type: 'date',
        list: false,
        section: 'Dados profissionais',
        hint: 'Registra a situação profissional e desativa o cadastro para NOVAS atribuições. NÃO apaga histórico de vendas, carteira, metas nem comissões já apuradas.',
      },
      {
        ...ativo,
        section: 'Dados profissionais',
        hint: 'Inativo sai das opções de novos cadastros e do vínculo com novos pedidos; o histórico comercial permanece.',
      },

      // ---------------- Contato ----------------
      { name: 'telefone', label: 'Telefone comercial', type: 'phone', maxLength: 20, search: true, section: 'Contato' },
      { name: 'celular', label: 'Celular', type: 'phone', maxLength: 20, list: false, search: true, section: 'Contato' },
      { name: 'whatsapp', label: 'WhatsApp', type: 'phone', maxLength: 20, list: false, search: true, section: 'Contato' },
      { name: 'email', label: 'E-mail comercial', type: 'email', maxLength: 160, search: true, section: 'Contato' },

      // ---------------- Endereço ----------------
      { name: 'cep', label: 'CEP', type: 'cep', list: false, section: 'Endereço' },
      { name: 'logradouro', label: 'Logradouro', type: 'text', maxLength: 160, list: false, section: 'Endereço' },
      { name: 'numero', label: 'Número', type: 'text', maxLength: 20, list: false, section: 'Endereço' },
      { name: 'complemento', label: 'Complemento', type: 'text', maxLength: 80, list: false, section: 'Endereço' },
      { name: 'bairro', label: 'Bairro', type: 'text', maxLength: 80, list: false, section: 'Endereço' },
      { name: 'cidade', label: 'Cidade', type: 'text', maxLength: 80, list: false, search: true, section: 'Endereço' },
      { name: 'uf', label: 'UF', type: 'uf', list: false, search: true, section: 'Endereço' },
      { name: 'pais', label: 'País', type: 'text', maxLength: 60, default: 'Brasil', list: false, section: 'Endereço', hint: 'Padrão Brasil. O campo é texto para permitir outros países sem reescrever o cadastro.' },

      // ---------------- Comercial ----------------
      {
        name: 'comissao_pct',
        label: 'Comissão padrão (%)',
        type: 'percent',
        min: 0,
        max: 100,
        default: 0,
        section: 'Comercial',
        hint: 'Padrão de referência do cadastro. A comissão efetiva é apurada pelo MOTOR (planos/regras/atribuição) sobre faturas efetivamente LIQUIDADAS — nunca sobre a venda criada.',
      },
      {
        name: 'territorio_id',
        label: 'Território',
        type: 'ref',
        ref: 'territorios',
        search: true,
        section: 'Comercial',
        hint: 'Vínculo com o DOMÍNIO de territórios (não é uma segunda tabela). O texto legado “Região” continua válido.',
      },
      {
        name: 'regiao',
        label: 'Região (legado)',
        type: 'text',
        search: true,
        maxLength: 80,
        section: 'Comercial',
        hint: 'Texto livre herdado, preservado por compatibilidade. Para estrutura comercial com hierarquia e dono, use Território.',
      },

      // ---------------- Acesso ao ERP ----------------
      {
        name: 'usuario_id',
        label: 'Usuário do sistema',
        type: 'ref',
        ref: 'usuarios',
        list: false,
        search: true,
        section: 'Acesso ao ERP',
        hint: 'Vínculo OPCIONAL e único por empresa (uq_representantes_usuario_empresa): vincule para que a pessoa veja as próprias vendas e comissões ao entrar no ERP.',
      },

      // ---------------- Observações ----------------
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true, section: 'Observações' },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM (server-side, o mesmo contrato `f.<campo>`): status,
    // tipo de representante, tipo de pessoa, território estruturado e usuário.
    // `equipe_id` é um filtro VIRTUAL (a composição vive em `equipe_membros` e é
    // resolvida no servidor em lote — nunca uma coluna duplicada aqui).
    filterFields: ['tipo_representante', 'tipo_pessoa', 'territorio_id', 'usuario_id', 'ativo'],
    // Recorte de um clique acima da tabela — mesmo contrato `f.ativo` de Cores,
    // Fornecedores e Insumos (nenhum SQL novo).
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todos' },
          { value: 'true', label: 'Ativos' },
          { value: 'false', label: 'Inativos' },
        ],
      },
    ],
    // Coluna "Utilização": pedidos de venda da EMPRESA ATIVA vinculados ao
    // representante (`vendas.representante_id`). Contagem agregada no servidor
    // em UMA consulta por página (`anotarUsoVinculado`) — nunca um N+1 e nunca
    // um número inventado. Não é faturamento, nem meta, nem ranking.
    uso: { recurso: 'vendas', campo: 'representante_id', singular: 'venda', plural: 'vendas' },
  },

  // ----------------------------------------------------------------
  // CRM 3.0 — funil de vendas (leads, oportunidades, atividades)
  // ----------------------------------------------------------------
  crm_motivos_perda: {
    key: 'crm_motivos_perda',
    table: 'crm_motivos_perda',
    label: 'Motivos de perda',
    singular: 'Motivo de perda',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Catálogo de motivos pelos quais uma oportunidade foi perdida. Oportunidade perdida exige motivo.',
    fields: [
      { name: 'nome', label: 'Motivo', type: 'text', required: true, search: true, maxLength: 120, placeholder: 'Preço, prazo, concorrente, sem orçamento...' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    quickFilters: [
      { field: 'ativo', label: 'Status', options: [
        { value: '', label: 'Todos' },
        { value: 'true', label: 'Ativos' },
        { value: 'false', label: 'Inativos' },
      ] },
    ],
  },
  crm_leads: {
    key: 'crm_leads',
    table: 'crm_leads',
    label: 'Leads',
    singular: 'Lead',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Topo do funil: contato potencial ainda não convertido em cliente. Pode virar oportunidade e/ou cliente sem duplicar o cadastro.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 160, placeholder: 'Nome ou razão social do lead' },
      { name: 'documento', label: 'CPF/CNPJ', type: 'document', documento: 'ambos', maxLength: 20, search: true, placeholder: 'apenas dígitos' },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160 },
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 30 },
      // ORIGEM — o texto original (0049) é PRESERVADO e continua sendo gravado.
      // A referência controlada (`origem_id`) entra ao lado, para medir conversão
      // por origem/campanha sem quebrar o dado histórico.
      { name: 'origem', label: 'Origem (texto)', type: 'select', search: true, options: [
        { value: 'indicacao', label: 'Indicação' },
        { value: 'site', label: 'Site' },
        { value: 'feira', label: 'Feira / evento' },
        { value: 'outbound', label: 'Outbound' },
        { value: 'outro', label: 'Outro' },
      ] },
      { name: 'origem_id', label: 'Origem (cadastro)', type: 'ref', ref: 'crm_origens', search: true, hint: 'Origem controlada — permite medir conversão por origem.' },
      { name: 'canal', label: 'Canal', type: 'select', search: true, options: [
        { value: 'site', label: 'Site' },
        { value: 'marketplace', label: 'Marketplace' },
        { value: 'loja_fisica', label: 'Loja física' },
        { value: 'indicacao', label: 'Indicação' },
        { value: 'evento', label: 'Evento' },
        { value: 'outbound', label: 'Outbound' },
        { value: 'outro', label: 'Outro' },
      ] },
      { name: 'campanha_id', label: 'Campanha', type: 'ref', ref: 'crm_campanhas', search: true },
      { name: 'utm_source', label: 'UTM source', type: 'text', maxLength: 120, list: false },
      { name: 'utm_medium', label: 'UTM medium', type: 'text', maxLength: 120, list: false },
      { name: 'utm_campaign', label: 'UTM campaign', type: 'text', maxLength: 120, list: false },
      { name: 'utm_content', label: 'UTM content', type: 'text', maxLength: 120, list: false },
      { name: 'utm_term', label: 'UTM term', type: 'text', maxLength: 120, list: false },
      // SCORE — calculado pelo SERVIDOR (regras explicáveis). Readonly: um PUT
      // do cliente não forja pontuação. O motivo fica ao lado do número.
      { name: 'score', label: 'Score', type: 'integer', readonly: true, min: 0, max: 100 },
      // CLASSIFICAÇÃO E FATORES — derivados do score pelo SERVIDOR (0058). O
      // número sozinho não é auditável: `score_fatores` guarda cada parcela com
      // a evidência que a gerou (origem, interação, recência...), e
      // `score_classificacao` dá a faixa pronta para a lista.
      {
        name: 'score_classificacao',
        label: 'Classificação',
        type: 'select',
        readonly: true,
        options: [
          { value: 'frio', label: 'Frio', tone: 'slate' },
          { value: 'morno', label: 'Morno', tone: 'amber' },
          { value: 'quente', label: 'Quente', tone: 'blue' },
          { value: 'prioritario', label: 'Prioritário', tone: 'green' },
        ],
      },
      { name: 'score_motivo', label: 'Por que este score', type: 'text', readonly: true, list: false, wide: true },
      { name: 'score_fatores', label: 'Fatores do score', type: 'json', readonly: true, list: false, form: false },
      { name: 'score_atualizado_em', label: 'Score calculado em', type: 'datetime', readonly: true, list: false },
      { name: 'status', label: 'Status', type: 'select', required: true, search: true, options: [
        { value: 'novo', label: 'Novo', tone: 'blue' },
        { value: 'contato', label: 'Contato', tone: 'amber' },
        { value: 'qualificacao', label: 'Qualificação', tone: 'amber' },
        { value: 'proposta', label: 'Proposta', tone: 'blue' },
        { value: 'ganho', label: 'Ganho', tone: 'green' },
        { value: 'perdido', label: 'Perdido', tone: 'red' },
      ] },
      { name: 'valor_estimado', label: 'Valor estimado', type: 'money', min: 0 },
      { name: 'probabilidade', label: 'Probabilidade (%)', type: 'percent', min: 0, max: 100, default: 0 },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true, hint: 'Preenchido quando o lead vira cliente.' },
      // Marca de conversão (Lead → Oportunidade). É READONLY de propósito: quem
      // grava é o endpoint POST /api/crm/leads/:id/converter, dentro da mesma
      // transação que cria a oportunidade — é a chave de idempotência da
      // conversão (compare-and-swap). Um PUT do cliente não pode forjá-la.
      { name: 'lead_convertido_em', label: 'Convertido em', type: 'datetime', readonly: true, list: false },
      { name: 'previsao_contato', label: 'Próximo contato', type: 'date' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', wide: true },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['status', 'origem', 'origem_id', 'canal', 'campanha_id', 'responsavel_id', 'ativo'],
    quickFilters: [
      { field: 'ativo', label: 'Status', options: [
        { value: '', label: 'Todos' },
        { value: 'true', label: 'Ativos' },
        { value: 'false', label: 'Inativos' },
      ] },
    ],
    uso: { recurso: 'crm_oportunidades', campo: 'lead_id', singular: 'oportunidade', plural: 'oportunidades' },
  },
  crm_oportunidades: {
    key: 'crm_oportunidades',
    table: 'crm_oportunidades',
    label: 'Oportunidades',
    singular: 'Oportunidade',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Negociação em pipeline. O estágio vem do funil CADASTRADO da empresa (Etapas do funil) — a lista abaixo é apenas a semente inicial. Oportunidade perdida exige motivo.',
    fields: [
      { name: 'nome', label: 'Oportunidade', type: 'text', required: true, search: true, maxLength: 160, placeholder: 'Nome da negociação' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true, hint: 'Cliente já cadastrado (ou deixe o lead como origem).' },
      { name: 'lead_id', label: 'Lead de origem', type: 'ref', ref: 'crm_leads', search: true, hint: 'Lead que originou esta oportunidade.' },
      { name: 'funil_id', label: 'Funil', type: 'ref', ref: 'crm_funis', search: true, hint: 'Funil configurável a que esta oportunidade pertence (padrão: o funil padrão da empresa).' },
      {
        name: 'etapa_id',
        label: 'Estágio (etapa do funil)',
        type: 'ref',
        ref: 'crm_etapas',
        search: true,
        hint: 'Etapa cadastrada no funil da empresa. É a referência operacional — vale a etapa, sua probabilidade e o histórico.',
      },
      {
        name: 'etapa',
        label: 'Estágio',
        type: 'select',
        // Não é `required` no schema: a etapa pode chegar por `etapa_id` (que é
        // a referência operacional) ou ser resolvida pelo cadastro do funil.
        // O servidor SEMPRE grava uma chave válida — ver
        // `aplicarEtapaNaOportunidade()` em crm.ts.
        search: true,
        hint: 'Chave da etapa (preenchida pelo cadastro do funil). A lista canônica só aparece enquanto a empresa não cadastrar etapas próprias.',
        // A AUTORIDADE é o cadastro da empresa (crm_etapas). As opções abaixo
        // são semente/compatibilidade: `GET /api/meta` as substitui pelas
        // etapas reais da empresa (ver `optionsFrom`).
        optionsFrom: { resource: 'crm_etapas', value: 'chave', label: 'nome' },
        options: [
        { value: 'prospeccao', label: 'Prospecção', tone: 'blue' },
        { value: 'qualificacao', label: 'Qualificação', tone: 'amber' },
        { value: 'proposta', label: 'Proposta', tone: 'blue' },
        { value: 'negociacao', label: 'Negociação', tone: 'amber' },
        { value: 'fechamento', label: 'Fechamento', tone: 'green' },
      ] },
      { name: 'status', label: 'Status', type: 'select', required: true, search: true, options: [
        { value: 'aberta', label: 'Aberta', tone: 'blue' },
        { value: 'ganha', label: 'Ganha', tone: 'green' },
        { value: 'perdida', label: 'Perdida', tone: 'red' },
      ] },
      { name: 'motivo_perda_id', label: 'Motivo da perda', type: 'ref', ref: 'crm_motivos_perda', list: false, hint: 'Obrigatório quando o status é perdida.' },
      { name: 'valor', label: 'Valor', type: 'money', min: 0 },
      { name: 'probabilidade', label: 'Probabilidade (%)', type: 'percent', min: 0, max: 100, default: 0 },
      { name: 'previsao_fechamento', label: 'Previsão de fechamento', type: 'date' },
      { name: 'data_fechamento', label: 'Data de fechamento', type: 'date', list: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', wide: true },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['etapa', 'etapa_id', 'status', 'funil_id', 'responsavel_id', 'cliente_id', 'ativo'],
    quickFilters: [
      { field: 'ativo', label: 'Status', options: [
        { value: '', label: 'Todos' },
        { value: 'true', label: 'Ativos' },
        { value: 'false', label: 'Inativos' },
      ] },
    ],
    uso: { recurso: 'crm_atividades', campo: 'oportunidade_id', singular: 'atividade', plural: 'atividades' },
  },
  crm_atividades: {
    key: 'crm_atividades',
    table: 'crm_atividades',
    label: 'Atividades',
    singular: 'Atividade',
    labelFields: ['tipo'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Registro de interação (chamada, visita, e-mail, reunião, tarefa, follow-up) vinculada a lead, oportunidade e/ou cliente.',
    fields: [
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, search: true, options: [
        { value: 'chamada', label: 'Chamada', tone: 'blue' },
        { value: 'visita', label: 'Visita', tone: 'blue' },
        { value: 'email', label: 'E-mail', tone: 'blue' },
        { value: 'reuniao', label: 'Reunião', tone: 'blue' },
        { value: 'tarefa', label: 'Tarefa', tone: 'amber' },
        { value: 'follow_up', label: 'Follow-up', tone: 'green' },
      ] },
      { name: 'lead_id', label: 'Lead', type: 'ref', ref: 'crm_leads', search: true, list: false },
      { name: 'oportunidade_id', label: 'Oportunidade', type: 'ref', ref: 'crm_oportunidades', search: true, list: false },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true, list: false },
      { name: 'data_atividade', label: 'Data', type: 'datetime', required: true },
      { name: 'resultado', label: 'Resultado', type: 'select', options: [
        { value: 'realizado', label: 'Realizado', tone: 'green' },
        { value: 'agendado', label: 'Agendado', tone: 'amber' },
        { value: 'nao_compareceu', label: 'Não compareceu', tone: 'red' },
      ] },
      { name: 'resumo', label: 'Resumo', type: 'text', maxLength: 500, wide: true },
      { name: 'proxima_acao', label: 'Próxima ação', type: 'date' },
      { name: 'prioridade', label: 'Prioridade', type: 'select', search: true, default: 'media', options: [
        { value: 'baixa', label: 'Baixa', tone: 'slate' },
        { value: 'media', label: 'Média', tone: 'blue' },
        { value: 'alta', label: 'Alta', tone: 'amber' },
        { value: 'urgente', label: 'Urgente', tone: 'red' },
      ] },
      { name: 'status', label: 'Status', type: 'select', search: true, default: 'pendente', options: [
        { value: 'pendente', label: 'Pendente', tone: 'amber' },
        { value: 'concluida', label: 'Concluída', tone: 'green' },
        { value: 'cancelada', label: 'Cancelada', tone: 'slate' },
      ] },
      { name: 'lembrete_em', label: 'Lembrete', type: 'datetime', hint: 'Quando este compromisso deve aparecer na agenda (hoje/atrasado/próximo).' },
      // Carimbo do disparo do lembrete (0058). Readonly: quem grava é o
      // scheduler, com UPDATE condicional — é a chave de idempotência que
      // impede o mesmo lembrete ser notificado duas vezes.
      { name: 'lembrete_enviado_em', label: 'Lembrete enviado em', type: 'datetime', readonly: true, list: false },
      { name: 'concluida_em', label: 'Concluída em', type: 'datetime' },
      { name: 'cancelada_em', label: 'Cancelada em', type: 'datetime', readonly: true, list: false },
      { name: 'motivo_cancelamento', label: 'Motivo do cancelamento', type: 'text', maxLength: 300, list: false, wide: true },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      ...auditFields,
    ],
    orderBy: { field: 'data_atividade', dir: 'desc' },
    filterFields: ['tipo', 'resultado', 'prioridade', 'status', 'responsavel_id', 'ativo'],
    quickFilters: [
      { field: 'status', label: 'Status', options: [
        { value: '', label: 'Todas' },
        { value: 'pendente', label: 'Pendentes' },
        { value: 'concluida', label: 'Concluídas' },
        { value: 'cancelada', label: 'Canceladas' },
      ] },
    ],
  },

  // --------------------------------------------------------------------------
  // CRM 9.2 — CAIXA DE ENTRADA INTERNA (migration 0113)
  //
  // Notificação INTERNA entregue ao responsável por uma atividade (atribuição,
  // lembrete, vencida, troca de responsável, conclusão, reagendamento, falha).
  // É um REGISTRO de aviso — não altera a atividade e NÃO envia nada externo.
  // A leitura pelo CRUD genérico é recortada por empresa E por usuário (cada um
  // só vê a própria caixa); a marcação de "lida" é por endpoint próprio.
  // --------------------------------------------------------------------------
  crm_notificacoes: {
    key: 'crm_notificacoes',
    table: 'crm_notificacoes',
    label: 'Notificações do CRM',
    singular: 'Notificação do CRM',
    labelFields: ['titulo'],
    empresa: true,
    internal: true,
    minPerfil: 'gerente',
    ops: READ_ONLY,
    notice:
      'Caixa de entrada interna do CRM. Gerada pelo ciclo de vida da atividade; a entrega é idempotente por (empresa, chave) e não dispara conector externo.',
    fields: [
      { name: 'atividade_id', label: 'Atividade', type: 'ref', ref: 'crm_atividades' },
      { name: 'tipo', label: 'Tipo', type: 'select', search: true, options: [
        { value: 'atribuicao', label: 'Atribuição', tone: 'blue' },
        { value: 'lembrete', label: 'Lembrete', tone: 'amber' },
        { value: 'vencida', label: 'Vencida', tone: 'red' },
        { value: 'alteracao_responsavel', label: 'Troca de responsável', tone: 'blue' },
        { value: 'conclusao', label: 'Conclusão', tone: 'green' },
        { value: 'reagendamento', label: 'Reagendamento', tone: 'amber' },
        { value: 'cancelamento', label: 'Cancelamento', tone: 'slate' },
        { value: 'falha', label: 'Falha de processamento', tone: 'red' },
      ] },
      { name: 'severidade', label: 'Severidade', type: 'select', options: [
        { value: 'baixa', label: 'Baixa', tone: 'slate' },
        { value: 'media', label: 'Média', tone: 'blue' },
        { value: 'alta', label: 'Alta', tone: 'amber' },
        { value: 'critica', label: 'Crítica', tone: 'red' },
      ] },
      { name: 'usuario_id', label: 'Destinatário', type: 'ref', ref: 'usuarios', search: true },
      { name: 'ator_id', label: 'Origem (usuário)', type: 'ref', ref: 'usuarios', list: false },
      { name: 'titulo', label: 'Título', type: 'text', search: true, wide: true },
      { name: 'detalhe', label: 'Detalhe', type: 'textarea', wide: true },
      { name: 'payload', label: 'Contexto', type: 'json', list: false, form: false },
      { name: 'lida_em', label: 'Lida em', type: 'datetime', readonly: true },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', readonly: true, list: false },
      { name: 'criado_em', label: 'Criada em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['tipo', 'severidade', 'usuario_id', 'atividade_id'],
  },
  // --------------------------------------------------------------------------
  // PRODUÇÃO 3.0 — CALENDÁRIO PRODUTIVO (migration 0062, P2-15)
  //
  // A capacidade conta dias úteis = seg–sex MENOS estes feriados. Feriado móvel
  // (Carnaval, Sexta-feira Santa) não é derivado: entra como linha do ano.
  // --------------------------------------------------------------------------
  feriados: {
    key: 'feriados',
    table: 'feriados',
    empresa: true,
    minPerfil: 'gerente',
    label: 'Feriados',
    singular: 'Feriado',
    labelFields: ['nome', 'data'],
    ops: ALL_OPS,
    notice:
      'Calendário produtivo por empresa: a capacidade desconta estes dias dos dias úteis. Feriado de data fixa pode ser marcado como recorrente; feriado móvel precisa ser cadastrado no ano (não é calculado).',
    fields: [
      { name: 'data', label: 'Data', type: 'date', required: true, search: true },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Natal, Carnaval, Aniversário da cidade...' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'nacional',
        options: [
          { value: 'nacional', label: 'Nacional' },
          { value: 'estadual', label: 'Estadual' },
          { value: 'municipal', label: 'Municipal' },
          { value: 'empresa', label: 'Empresa (parada própria)' },
        ],
      },
      { name: 'uf', label: 'UF', type: 'uf', maxLength: 2, list: false },
      {
        name: 'recorrente',
        label: 'Repete todo ano',
        type: 'boolean',
        default: false,
        hint: 'Data fixa anual (25/12, 01/01). Feriados móveis não são calculados: cadastre uma linha por ano.',
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 300, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'asc' },
    filterFields: ['tipo', 'recorrente', 'ativo'],
  },

  // --------------------------------------------------------------------------
  // ESTOQUE 3.0 — UNIDADES DE MEDIDA E CONVERSÃO DECLARADA (migration 0060)
  //
  // Conversão é DADO da empresa, não conhecimento do ERP: comprar em rolo e
  // consumir em metro só funciona se a empresa declarar 1 rolo = N metros.
  // Sem regra, nada é convertido (estoque/compras/MRP declaram a ausência).
  // --------------------------------------------------------------------------
  unidades_medida: {
    key: 'unidades_medida',
    table: 'unidades_medida',
    empresa: true,
    minPerfil: 'gerente',
    label: 'Unidades de medida',
    singular: 'Unidade de medida',
    labelFields: ['codigo', 'nome'],
    ops: ALL_OPS,
    notice:
      'Catálogo de unidades da empresa. A GRANDEZA impede conversão sem sentido (metro ≠ quilo): a conversão só é aceita entre unidades da mesma grandeza.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 12, placeholder: 'rolo, m, kg, cx...', hint: 'Sigla usada nos cadastros e nos arquivos. Única por empresa.' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 60 },
      {
        name: 'grandeza',
        label: 'Grandeza',
        type: 'select',
        required: true,
        default: 'contagem',
        list: false,
        options: [
          { value: 'comprimento', label: 'Comprimento' },
          { value: 'massa', label: 'Massa' },
          { value: 'volume', label: 'Volume' },
          { value: 'area', label: 'Área' },
          { value: 'contagem', label: 'Contagem' },
          { value: 'tempo', label: 'Tempo' },
        ],
        hint: 'Só se converte dentro da mesma grandeza.',
      },
      { name: 'casas_decimais', label: 'Casas decimais', type: 'integer', min: 0, max: 4, default: 2, list: false },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'codigo', dir: 'asc' },
    filterFields: ['grandeza', 'ativo'],
  },

  unidade_conversoes: {
    key: 'unidade_conversoes',
    table: 'unidade_conversoes',
    empresa: true,
    minPerfil: 'gerente',
    label: 'Conversões de unidade',
    singular: 'Conversão de unidade',
    labelFields: ['de_codigo', 'para_codigo'],
    ops: ALL_OPS,
    notice:
      'Regra explícita: 1 [de] = [fator] [para]. O ERP converte SOMENTE o que está aqui — nunca estima fator por semelhança.',
    fields: [
      { name: 'de_codigo', label: 'De', type: 'text', required: true, search: true, maxLength: 12, placeholder: 'rolo' },
      { name: 'para_codigo', label: 'Para', type: 'text', required: true, search: true, maxLength: 12, placeholder: 'm' },
      { name: 'fator', label: 'Fator', type: 'number', required: true, min: 0.000001, hint: '1 [de] = fator [para]. Ex.: rolo → m, fator 50.' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 300, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'de_codigo', dir: 'asc' },
    filterFields: ['ativo'],
  },

  // --------------------------------------------------------------------------
  // FINANCEIRO 3.0 — LOTES DE IMPORTAÇÃO CONTÁBIL (migration 0059)
  //
  // O lote é o CABEÇALHO da importação; as partidas vivem no livro único
  // (`lancamentos_financeiros`). Recurso READ-ONLY: quem cria é o endpoint
  // POST /api/financeiro/importacao-contabil (transacional e idempotente).
  // --------------------------------------------------------------------------
  fin_periodos_contabeis: {
    key: 'fin_periodos_contabeis', table: 'fin_periodos_contabeis', empresa: true,
    internal: true, label: 'Períodos de escrituração contábil', singular: 'Período contábil',
    labelFields: ['competencia'], ops: READ_ONLY, minPerfil: 'gerente',
    fields: [
      { name: 'competencia', label: 'Competência', type: 'date', readonly: true },
      { name: 'estado', label: 'Estado', type: 'text', readonly: true },
      { name: 'abrangencia', label: 'Abrangência', type: 'text', readonly: true, default: 'escrituracao' },
      { name: 'motivo', label: 'Motivo', type: 'text', readonly: true },
      { name: 'alterado_por', label: 'Responsável', type: 'integer', readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'competencia', dir: 'desc' },
  },

  fin_importacoes_contabeis: {
    key: 'fin_importacoes_contabeis',
    table: 'fin_importacoes_contabeis',
    empresa: true,
    label: 'Importações contábeis',
    singular: 'Importação contábil',
    labelFields: ['arquivo', 'hash'],
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice:
      'Lote de lançamentos contábeis importado do contador. As partidas ficam no MESMO livro (Lançamentos financeiros) com a origem marcada — não existe segundo ledger.',
    fields: [
      { name: 'arquivo', label: 'Arquivo', type: 'text', maxLength: 240, search: true },
      { name: 'hash', label: 'Hash do conteúdo', type: 'text', maxLength: 64, list: false, hint: 'Chave de idempotência: o mesmo lote não é importado duas vezes.' },
      { name: 'competencia', label: 'Competência', type: 'date' },
      { name: 'entradas', label: 'Lançamentos', type: 'integer', readonly: true },
      { name: 'partidas', label: 'Partidas', type: 'integer', readonly: true },
      { name: 'total_debitos', label: 'Total débitos', type: 'money', readonly: true },
      { name: 'total_creditos', label: 'Total créditos', type: 'money', readonly: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        readonly: true,
        options: [
          { value: 'aplicada', label: 'Aplicada', tone: 'green' },
          { value: 'estornada', label: 'Estornada', tone: 'slate' },
        ],
      },
      { name: 'criado_em', label: 'Importado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['status'],
  },

  // --------------------------------------------------------------------------
  // CRM 3.0 — FUNIL CONFIGURÁVEL E ORIGEM/CAMPANHA (migration 0051)
  // --------------------------------------------------------------------------
  crm_funis: {
    key: 'crm_funis',
    table: 'crm_funis',
    label: 'Funis',
    singular: 'Funil',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Um funil por operação comercial. O funil PADRÃO da empresa é único (garantido por índice parcial no banco).',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'descricao', label: 'Descrição', type: 'text', maxLength: 300, wide: true },
      { name: 'padrao', label: 'Funil padrão', type: 'boolean', default: false, hint: 'Só pode haver um por empresa.' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    uso: { recurso: 'crm_etapas', campo: 'funil_id', singular: 'etapa', plural: 'etapas' },
    // SEMENTE de demonstração — espelha exatamente o INSERT da migration 0051.
    // Não é funil oculto: é o mesmo funil padrão que a empresa recebe no banco.
    mock: [{ id: 1, nome: 'Funil comercial', descricao: 'Funil padrão (semente da migration 0051).', padrao: true, ativo: true, empresa_id: 1 }],
  },
  crm_etapas: {
    key: 'crm_etapas',
    table: 'crm_etapas',
    label: 'Etapas do funil',
    singular: 'Etapa',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'ESTA é a autoridade do funil: etapa cadastrada aqui pode ser usada imediatamente nas oportunidades (ordem, probabilidade e ativo valem para o CRM inteiro).',
    fields: [
      { name: 'funil_id', label: 'Funil', type: 'ref', ref: 'crm_funis', required: true, search: true },
      { name: 'nome', label: 'Nome da etapa', type: 'text', required: true, search: true, maxLength: 80 },
      {
        name: 'chave',
        label: 'Chave',
        type: 'text',
        required: true,
        maxLength: 40,
        pattern: '^[a-z][a-z0-9_]{0,39}$',
        patternMessage: 'Use minúsculas, sem acento nem espaço (ex.: demonstracao, aprovacao_juridica)',
        hint: 'Identificador técnico da etapa (é o valor gravado na oportunidade). Livre: crie a etapa que a sua operação usa.',
      },
      { name: 'ordem', label: 'Ordem', type: 'integer', required: true, min: 0, default: 0 },
      { name: 'probabilidade', label: 'Probabilidade (%)', type: 'percent', min: 0, max: 100, default: 0 },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'ordem', dir: 'asc' },
    filterFields: ['funil_id', 'ativo'],
    // SEMENTE de demonstração — mesmas 5 etapas que a 0051 cria por empresa.
    mock: [
      { id: 1, funil_id: 1, nome: 'Prospecção', chave: 'prospeccao', ordem: 1, probabilidade: 10, ativo: true, empresa_id: 1 },
      { id: 2, funil_id: 1, nome: 'Qualificação', chave: 'qualificacao', ordem: 2, probabilidade: 25, ativo: true, empresa_id: 1 },
      { id: 3, funil_id: 1, nome: 'Proposta', chave: 'proposta', ordem: 3, probabilidade: 50, ativo: true, empresa_id: 1 },
      { id: 4, funil_id: 1, nome: 'Negociação', chave: 'negociacao', ordem: 4, probabilidade: 75, ativo: true, empresa_id: 1 },
      { id: 5, funil_id: 1, nome: 'Fechamento', chave: 'fechamento', ordem: 5, probabilidade: 90, ativo: true, empresa_id: 1 },
    ],
  },
  crm_origens: {
    key: 'crm_origens',
    table: 'crm_origens',
    label: 'Origens',
    singular: 'Origem',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Catálogo controlado de origens de lead. O texto original do lead continua preservado — a referência é adicionada ao lado.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'canal', label: 'Canal', type: 'select', search: true, options: [
        { value: 'site', label: 'Site' },
        { value: 'marketplace', label: 'Marketplace' },
        { value: 'loja_fisica', label: 'Loja física' },
        { value: 'indicacao', label: 'Indicação' },
        { value: 'evento', label: 'Evento' },
        { value: 'outbound', label: 'Outbound' },
        { value: 'outro', label: 'Outro' },
      ] },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['canal', 'ativo'],
  },
  crm_campanhas: {
    key: 'crm_campanhas',
    table: 'crm_campanhas',
    label: 'Campanhas',
    singular: 'Campanha',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Campanha de aquisição vinculada a uma origem. O investimento permite calcular custo por lead/oportunidade no painel.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'origem_id', label: 'Origem', type: 'ref', ref: 'crm_origens', search: true },
      { name: 'inicio', label: 'Início', type: 'date' },
      { name: 'fim', label: 'Fim', type: 'date' },
      { name: 'investimento', label: 'Investimento', type: 'money', min: 0, list: false },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['origem_id', 'ativo'],
  },

  // ==========================================================================
  // ONDA 4 / D1 — CUSTOMER PLATFORM: atendimento (service) e segmentação.
  // Usa o customer master EXISTENTE (`clientes`) e os documentos canônicos
  // (`vendas`, `devolucoes`, `commerce_pedidos`, `payment_intents`).
  // ==========================================================================
  service_sla_politicas: {
    key: 'service_sla_politicas',
    table: 'service_sla_politicas',
    label: 'Políticas de SLA',
    singular: 'Política de SLA',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Prazo de resposta e de resolução por prioridade. O ticket copia os prazos vigentes no momento da abertura.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'prioridade', label: 'Prioridade', type: 'select', required: true, search: true, options: SERVICE_PRIORIDADE },
      { name: 'resposta_horas', label: 'Resposta (horas)', type: 'integer', required: true, min: 1 },
      { name: 'resolucao_horas', label: 'Resolução (horas)', type: 'integer', required: true, min: 1, hint: 'Deve ser maior ou igual ao prazo de resposta.' },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'prioridade', dir: 'asc' },
    filterFields: ['prioridade', 'ativo'],
  },
  service_ticket_categorias: {
    key: 'service_ticket_categorias',
    table: 'service_ticket_categorias',
    label: 'Categorias de atendimento',
    singular: 'Categoria de atendimento',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Classificação do ticket (reclamação, troca, dúvida...). Alimenta os indicadores por categoria.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['ativo'],
    uso: { recurso: 'service_tickets', campo: 'categoria_id', singular: 'ticket', plural: 'tickets' },
  },
  service_tickets: {
    key: 'service_tickets',
    table: 'service_tickets',
    label: 'Tickets de atendimento',
    singular: 'Ticket',
    labelFields: ['numero'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Atendimento do cliente. Referencia pedido, devolução e pagamento REAIS — não cria pedido, não cobra e não estorna. O histórico fica em interações.',
    fields: [
      { name: 'numero', label: 'Número', type: 'text', readonly: true, search: true, maxLength: 40, hint: 'Gerado pelo servidor na abertura.' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true, required: true },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'service_ticket_categorias', search: true },
      { name: 'prioridade', label: 'Prioridade', type: 'select', required: true, default: 'media', search: true, options: SERVICE_PRIORIDADE },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'aberto', search: true, options: SERVICE_STATUS },
      { name: 'assunto', label: 'Assunto', type: 'text', required: true, search: true, maxLength: 160 },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 4000, list: false, wide: true },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      { name: 'canal', label: 'Canal', type: 'select', required: true, default: 'interno', search: true, options: SERVICE_CANAL },
      // Vínculos com documentos canônicos (nenhuma cópia de dados):
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', search: true, list: false },
      { name: 'devolucao_id', label: 'Devolução', type: 'ref', ref: 'devolucoes', search: true, list: false },
      { name: 'commerce_pedido_id', label: 'Pedido Commerce', type: 'integer', search: true, list: false, hint: 'Id do pedido em commerce_pedidos da empresa ativa.' },
      { name: 'payment_intent_id', label: 'Intenção de pagamento', type: 'integer', list: false },
      // Prazos e marcos (SLA):
      { name: 'prazo_resposta_em', label: 'Prazo de resposta', type: 'datetime', readonly: true, list: false },
      { name: 'prazo_resolucao_em', label: 'Prazo de resolução', type: 'datetime', readonly: true, list: false },
      { name: 'primeira_resposta_em', label: 'Primeira resposta', type: 'datetime', readonly: true, list: false },
      { name: 'resolvido_em', label: 'Resolvido em', type: 'datetime', readonly: true },
      { name: 'fechado_em', label: 'Fechado em', type: 'datetime', readonly: true, list: false },
      { name: 'resolucao', label: 'Resolução', type: 'textarea', maxLength: 4000, list: false, wide: true },
      { name: 'criado_por', label: 'Aberto por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['status', 'prioridade', 'categoria_id', 'responsavel_id', 'cliente_id', 'canal'],
    quickFilters: [
      { field: 'status', label: 'Situação', options: [
        { value: '', label: 'Todos' },
        { value: 'aberto', label: 'Abertos' },
        { value: 'em_atendimento', label: 'Em atendimento' },
        { value: 'aguardando_cliente', label: 'Aguardando cliente' },
        { value: 'resolvido', label: 'Resolvidos' },
        { value: 'fechado', label: 'Fechados' },
      ] },
    ],
    uso: { recurso: 'service_ticket_interacoes', campo: 'ticket_id', singular: 'interação', plural: 'interações' },
  },
  service_ticket_interacoes: {
    key: 'service_ticket_interacoes',
    table: 'service_ticket_interacoes',
    label: 'Interações do ticket',
    singular: 'Interação',
    labelFields: ['tipo'],
    empresa: true,
    // Trilha APPEND-ONLY: gravada pelo servidor a cada nota/resposta/transição.
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Histórico real do ticket: notas, respostas e transições de situação, com autor e horário. Não é editável nem apagável pela API.',
    fields: [
      { name: 'ticket_id', label: 'Ticket', type: 'ref', ref: 'service_tickets', required: true, search: true },
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, search: true, options: [
        { value: 'nota', label: 'Nota interna', tone: 'slate' },
        { value: 'resposta', label: 'Resposta ao cliente', tone: 'blue' },
        { value: 'status', label: 'Mudança de situação', tone: 'amber' },
        { value: 'atribuicao', label: 'Atribuição', tone: 'slate' },
        { value: 'resolucao', label: 'Resolução', tone: 'green' },
      ] },
      { name: 'autor_id', label: 'Autor', type: 'ref', ref: 'usuarios' },
      { name: 'mensagem', label: 'Mensagem', type: 'textarea', maxLength: 4000, wide: true },
      { name: 'status_anterior', label: 'Situação anterior', type: 'text', list: false },
      { name: 'status_novo', label: 'Situação nova', type: 'text' },
      { name: 'publico', label: 'Visível ao cliente', type: 'boolean', default: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['ticket_id', 'tipo'],
  },
  customer_segments: {
    key: 'customer_segments',
    table: 'customer_segments',
    label: 'Segmentos de cliente',
    singular: 'Segmento',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Regra de segmentação (RFV/categoria/canal/engajamento) avaliada contra dados REAIS do cliente. A contagem vem do endpoint de avaliação — nunca de número fictício.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      { name: 'regra', label: 'Regra (JSON)', type: 'json', list: false, hint: 'Ex.: {"recencia_dias_max":30,"frequencia_min":3,"valor_min":500,"consentimento_marketing":true}.' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['ativo'],
  },
  customer_consents: {
    key: 'customer_consents',
    table: 'customer_consents',
    label: 'Consentimentos',
    singular: 'Consentimento',
    labelFields: ['finalidade'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Consentimento LGPD por cliente e finalidade. Campanhas e comunicações só alcançam quem consentiu.',
    fields: [
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, search: true },
      { name: 'finalidade', label: 'Finalidade', type: 'select', required: true, search: true, options: [
        { value: 'marketing', label: 'Marketing', tone: 'blue' },
        { value: 'comunicacao', label: 'Comunicação', tone: 'blue' },
        { value: 'dados_analiticos', label: 'Dados analíticos', tone: 'slate' },
        { value: 'cookies', label: 'Cookies', tone: 'slate' },
      ] },
      { name: 'concedido', label: 'Concedido', type: 'boolean', default: false },
      { name: 'origem', label: 'Origem', type: 'text', maxLength: 120 },
      { name: 'evidencia', label: 'Evidência', type: 'text', maxLength: 500, list: false, wide: true },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'atualizado_em', dir: 'desc' },
    filterFields: ['cliente_id', 'finalidade', 'concedido'],
  },
  customer_preferences: {
    key: 'customer_preferences',
    table: 'customer_preferences',
    label: 'Preferências do cliente',
    singular: 'Preferência',
    labelFields: ['cliente_id'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Canal preferido, idioma e observações do cliente. Uma preferência por cliente.',
    fields: [
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, search: true, uniqueEmpresa: true },
      { name: 'canal_preferido', label: 'Canal preferido', type: 'select', search: true, options: SERVICE_CANAL },
      { name: 'idioma', label: 'Idioma', type: 'text', maxLength: 20 },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'cliente_id', dir: 'asc' },
    filterFields: ['canal_preferido'],
  },
  crm_estagio_historico: {
    key: 'crm_estagio_historico',
    table: 'crm_oportunidade_estagio_historico',
    label: 'Histórico de estágio',
    singular: 'Mudança de estágio',
    labelFields: ['estagio_novo'],
    empresa: true,
    // Histórico é ESCRITO PELO SERVIDOR (hook transacional na mudança de etapa).
    // Ninguém cria, edita ou apaga uma linha de histórico pela API.
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Trilha própria do funil: toda mudança de estágio é gravada aqui automaticamente, com usuário, data e observação.',
    fields: [
      { name: 'oportunidade_id', label: 'Oportunidade', type: 'ref', ref: 'crm_oportunidades', required: true, search: true },
      { name: 'funil_id', label: 'Funil', type: 'ref', ref: 'crm_funis', list: false },
      { name: 'estagio_anterior', label: 'Estágio anterior (chave)', type: 'text', search: true },
      { name: 'estagio_anterior_id', label: 'Etapa anterior (id)', type: 'integer', list: false },
      // SNAPSHOT: o rótulo gravado NA TRANSIÇÃO. Renomear a etapa depois não
      // altera esta coluna — é o registro histórico, não o cadastro atual.
      { name: 'estagio_anterior_nome', label: 'Nome anterior (histórico)', type: 'text', list: false },
      { name: 'estagio_novo', label: 'Estágio novo (chave)', type: 'text', required: true, search: true },
      { name: 'estagio_novo_id', label: 'Etapa nova (id)', type: 'integer', list: false },
      { name: 'estagio_novo_nome', label: 'Nome novo (histórico)', type: 'text' },
      { name: 'snapshot_versao', label: 'Versão do snapshot', type: 'integer', readonly: true, list: false },
      { name: 'status_anterior', label: 'Status anterior', type: 'text', list: false },
      { name: 'status_novo', label: 'Status novo', type: 'text', list: false },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'usuario_nome', label: 'Usuário (histórico)', type: 'text', list: false },
      { name: 'observacao', label: 'Observação', type: 'text', maxLength: 300, wide: true },
      { name: 'criado_em', label: 'Quando', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['oportunidade_id', 'estagio_novo'],
  },

  clientes: {
    key: 'clientes',
    empresa: true,
    // A06-14: o representante vê apenas os clientes da própria carteira.
    escopo: 'representante_id',
    table: 'clientes',
    label: 'Clientes',
    singular: 'Cliente',
    labelFields: ['nome'],
    ops: ALL_OPS,
    fields: [
      { name: 'nome', label: 'Nome / Razão social', type: 'text', required: true, search: true, maxLength: 160, wide: true },
      { name: 'pessoa', label: 'Tipo de pessoa', type: 'select', required: true, default: 'pj', options: PESSOA },
      { name: 'cnpj_cpf', label: 'CNPJ / CPF', type: 'document', search: true, maxLength: 20, hint: 'O dígito verificador é conferido no cadastro — documento inválido é recusado pela SEFAZ na hora de faturar.' },
      { name: 'razao_social', label: 'Razão social', type: 'text', maxLength: 160, list: false, wide: true, search: true },
      { name: 'nome_fantasia', label: 'Nome fantasia', type: 'text', maxLength: 160, list: false, search: true },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        default: 'loja',
        options: [
          { value: 'loja', label: 'Loja' },
          { value: 'atacadista', label: 'Atacadista' },
          { value: 'varejo', label: 'Varejo' },
        ],
      },

      // ---------------- Fiscal ----------------
      { name: 'rg_ie', label: 'RG / Inscrição estadual', type: 'text', maxLength: 30, list: false, search: true, section: 'Fiscal' },
      { name: 'indicador_ie', label: 'Indicador de IE', type: 'select', required: true, default: '9', list: false, section: 'Fiscal', options: INDICADOR_IE, hint: 'Campo indIEDest da NF-e. Errar aqui é a rejeição mais comum em venda para empresa.' },
      { name: 'im', label: 'Inscrição municipal', type: 'text', maxLength: 30, list: false, section: 'Fiscal' },
      { name: 'suframa', label: 'SUFRAMA', type: 'text', maxLength: 20, list: false, section: 'Fiscal' },

      ...camposEndereco(),

      // ---------------- Contato ----------------
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 20, search: true, section: 'Contato' },
      { name: 'whatsapp', label: 'WhatsApp', type: 'phone', maxLength: 20, list: false, search: true, section: 'Contato' },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160, search: true, section: 'Contato' },

      // ---------------- Comercial ----------------
      { name: 'limite_credito', label: 'Limite de crédito', type: 'money', min: 0, default: 0, list: false, section: 'Comercial', hint: 'Zero = sem limite definido.' },
      { name: 'representante_id', label: 'Vendedor padrão', type: 'ref', ref: 'representantes', list: false, search: true, section: 'Comercial' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true, section: 'Comercial' },

      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  categorias: {
    key: 'categorias',
    table: 'categorias',
    label: 'Categorias',
    singular: 'Categoria',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // SEC-04/P1-01: catálogo compartilhado (global). Leitura aberta; escrita gerente+.
    minPerfilEscrita: 'gerente',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, unique: true, search: true, maxLength: 60, placeholder: 'Camisa, Camiseta, Calça, Bermuda...' },
      { name: 'descricao', label: 'Descrição', type: 'text', search: true, maxLength: 160 },
      { name: 'grade_id', label: 'Grade padrão', type: 'ref', ref: 'grades', search: true, hint: 'Grade de tamanhos usada por padrão nos produtos desta categoria (o produto pode sobrescrever).' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM (server-side, mesmo mecanismo dos demais recursos):
    // grade padrão e status — as duas perguntas que se faz ao revisar o catálogo.
    filterFields: ['grade_id', 'ativo'],
    mock: [
      { id: 1, nome: 'Camisa', descricao: 'Camisas sociais e casuais', ativo: true, grade_id: 1 },
      { id: 2, nome: 'Camiseta', descricao: 'Malha, gola careca e polo', ativo: true, grade_id: 1 },
      { id: 3, nome: 'Calça', descricao: 'Jeans, sarja e alfaiataria', ativo: true, grade_id: 2 },
      { id: 4, nome: 'Bermuda', descricao: '', ativo: true, grade_id: 3 },
      { id: 5, nome: 'Jaqueta', descricao: '', ativo: true },
    ],
  },

  cores: {
    key: 'cores',
    table: 'cores',
    label: 'Cores',
    singular: 'Cor',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // SEC-04/P1-01: catálogo compartilhado (global). Leitura aberta; escrita gerente+.
    minPerfilEscrita: 'gerente',
    // Padrão LISTA → PÁGINA do BROBOND ERP: a inclusão e a edição vivem em
    // /cores/novo e /cores/:id/editar (rotas no cliente, registradas em
    // client/src/modules.ts › FORM_DIRETO). O formulário é o RecordForm
    // dirigido por estes metadados; NÃO existe drawer/modal para este
    // cadastro e o servidor (RBAC + validatePayload) continua sendo a
    // autoridade do contrato.
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, unique: true, search: true, maxLength: 40, placeholder: 'Azul marinho' },
      // `search: true`: a busca da listagem encontra a cor pelo código (ex.: 172038).
      // O valor continua opcional — o contrato atual e os dados existentes não
      // exigem HEX, e o banco não tem NOT NULL em `cores.hex`.
      { name: 'hex', label: 'Código HEX', type: 'color', maxLength: 7, search: true, placeholder: '#172038', hint: 'Opcional. Ex.: #172038.' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Filtros da LISTAGEM, no servidor: status (o recorte Todas/Ativas/Inativas
    // usa o mesmo contrato `f.ativo` dos demais recursos).
    filterFields: ['ativo'],
    // Recorte de um clique acima da tabela — mesmo contrato `f.ativo`.
    quickFilters: [
      {
        field: 'ativo',
        label: 'Status',
        options: [
          { value: '', label: 'Todas' },
          { value: 'true', label: 'Ativas' },
          { value: 'false', label: 'Inativas' },
        ],
      },
    ],
    // Coluna "Utilização": contagem REAL de produtos que usam a cor, recortada
    // pela empresa ativa. Não é número de exemplo — é a mesma contagem do
    // diagnóstico de vínculos (PR #83) e alimenta o modal de exclusão.
    uso: { recurso: 'produtos', campo: 'cor_id', singular: 'produto', plural: 'produtos' },
    mock: [
      { id: 1, nome: 'Preto', hex: '#111111', ativo: true },
      { id: 2, nome: 'Branco', hex: '#FFFFFF', ativo: true },
      { id: 3, nome: 'Azul marinho', hex: '#1F3A5F', ativo: true },
      { id: 4, nome: 'Cinza mescla', hex: '#9CA3AF', ativo: true },
      { id: 5, nome: 'Verde militar', hex: '#4B5320', ativo: true },
    ],
  },

  produtos: {
    key: 'produtos',
    empresa: true,
    table: 'produtos',
    label: 'Produtos',
    singular: 'Produto',
    labelFields: ['sku', 'nome'],
    ops: ALL_OPS,
    // STOREFRONT ENTERPRISE: galeria por produto E por variação — 20 mídias
    // permitem, por exemplo, 3 cores × 3 fotos + fotos gerais. O limite ainda
    // protege o upload; a vitrine só carrega a miniatura/rendição necessária.
    images: { max: 20 },
    detail: true,
    fields: [
      { name: 'fotos', label: 'Fotos', type: 'images', virtual: true, form: false, hint: 'Até 20 fotos por produto. A primeira é a principal; fotos podem ser vinculadas a uma variação.' },
            // Unicidade POR EMPRESA: é o que o banco garante (uq_produtos_sku_empresa) e o
      // que a suíte pg-multiempresa já exigia. Declarar `unique` (global) fazia o
      // modo memória recusar o mesmo SKU em outra empresa — divergência
      // memória × PostgreSQL que o contrato de tipos agora barra.
      { name: 'sku', label: 'SKU / Referência', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 40, placeholder: 'Ex.: CAM-001', section: 'Informações básicas' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, section: 'Informações básicas' },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias', search: true, section: 'Classificação' },
      { name: 'grade_id', label: 'Grade de tamanhos', type: 'ref', ref: 'grades', search: true, section: 'Classificação', hint: 'Define os tamanhos deste produto no estoque. Se vazio, herda a grade padrão da categoria.' },
      { name: 'colecao_id', label: 'Coleção', type: 'ref', ref: 'colecoes', search: true, section: 'Classificação' },
      { name: 'cor_id', label: 'Cor (cadastro)', type: 'ref', ref: 'cores', search: true, section: 'Classificação', hint: 'Cor padronizada, com amostra colorida.' },
      { name: 'cor', label: 'Cor (texto livre)', type: 'text', search: true, maxLength: 40, list: false, section: 'Classificação', hint: 'Use quando a cor ainda não estiver no cadastro (ex.: estampa).' },
      { name: 'custo', label: 'Custo unitário com impostos', type: 'money', min: 0, default: 0, section: 'Comercial', hint: 'Custo final unitário usado no valor do estoque e na rentabilidade. Na carga da planilha é calculado pelo ERP.' },
      { name: 'custo_unitario_fabricacao', label: 'Custo unitário de fabricação', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'custo_aquisicao_unitario', label: 'Custo unitário de aquisição', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'simples_nacional_pct', label: 'Simples Nacional (%)', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'simples_nacional_valor', label: 'Valor do Simples Nacional', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'icms_planilha_pct', label: 'ICMS da planilha (%)', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'icms2_planilha_pct', label: 'ICMS2 da planilha (%)', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'icms_planilha_valor', label: 'Valor ICMS calculado', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'icms2_planilha_valor', label: 'Valor ICMS2 calculado', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'total_imposto_pct', label: 'Total de impostos (%)', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'total_imposto_valor', label: 'Valor total de impostos', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'custo_total_imposto', label: 'Custo total com impostos', type: 'number', min: 0, readonly: true, list: false, section: 'Formação de preço' },
      { name: 'margem_atacado_pct', label: 'Margem bruta atacado (%)', type: 'number', readonly: true, list: false, section: 'Formação de preço' },
      { name: 'margem_varejo_pct', label: 'Margem bruta varejo (%)', type: 'number', readonly: true, list: false, section: 'Formação de preço' },
      { name: 'margem_varejo_2un_pct', label: 'Margem varejo a partir de 2 unidades (%)', type: 'number', readonly: true, list: false, section: 'Formação de preço' },
      { name: 'margem_varejo_cartao_pct', label: 'Margem varejo cartão à vista (%)', type: 'number', readonly: true, list: false, section: 'Formação de preço' },
      { name: 'margem_varejo_combo_cartao_pct', label: 'Margem varejo combo cartão (%)', type: 'number', readonly: true, list: false, section: 'Formação de preço' },
      { name: 'memoria_formacao_preco', label: 'Memória de formação de preço', type: 'json', readonly: true, list: false, form: false, wide: true, section: 'Formação de preço' },
      { name: 'preco_venda', label: 'Preço de venda (varejo)', type: 'money', min: 0, default: 0, section: 'Varejo e atacado' },
      { name: 'preco_atacado', label: 'Preço de venda atacado', type: 'money', min: 0, default: 0, list: false, section: 'Varejo e atacado', hint: 'Usado em catálogos/links de atacado e no pedido pelo site.' },
      { name: 'atacado_min_qtd', label: 'Qtd. mínima atacado', type: 'integer', min: 0, default: 0, list: false, section: 'Varejo e atacado', hint: 'Quantidade mínima para aplicar o preço de atacado.' },
      { name: 'exibir_site', label: 'Exibir no catálogo/site', type: 'boolean', default: false, list: false, section: 'Varejo e atacado', hint: 'Produto disponível para catálogos públicos e pedidos pelo site.' },
      { name: 'destaque', label: 'Destaque no catálogo', type: 'boolean', default: false, list: false, section: 'Varejo e atacado' },
      { name: 'codigo_barras', label: 'Código de barras (EAN)', type: 'text', uniqueEmpresa: true, search: true, maxLength: 14, list: false, placeholder: '7891234567895', gtin: true, pattern: '^(\\d{8}|\\d{12,14})$', patternMessage: 'Informe 8, 12, 13 ou 14 dígitos', hint: 'EAN-8, UPC-A, EAN-13 ou EAN-14 — o dígito verificador é conferido. Usado nas etiquetas.', section: 'Identificação e catálogo' },
      { name: 'composicao', label: 'Composição', type: 'text', maxLength: 120, list: false, placeholder: '100% algodão', section: 'Características' },
      { name: 'material', label: 'Material', type: 'text', maxLength: 120, list: false, search: true, placeholder: 'Algodão, linho, poliéster…', section: 'Características', hint: 'Material predominante. Texto livre — não substitui a composição detalhada.' },
      { name: 'modelagem', label: 'Modelagem', type: 'text', maxLength: 60, list: false, search: true, placeholder: 'Skinny, regular, wide…', section: 'Características' },
      { name: 'genero', label: 'Gênero / público', type: 'text', maxLength: 40, list: false, search: true, placeholder: 'Masculino, feminino, unissex…', section: 'Características' },
      { name: 'origem_dados', label: 'Origem do cadastro', type: 'select', list: false, section: 'Características', options: [
        { value: 'planilha', label: 'Planilha (carga oficial)' },
        { value: 'manual', label: 'Cadastro manual' },
        { value: 'importacao', label: 'Importação (arquivo)' },
        { value: 'api', label: 'Integração (API)' },
      ], hint: 'Procedência do registro — auditável. Não altera preço nem estoque.' },
      { name: 'atributos_adicionais', label: 'Atributos adicionais (JSON)', type: 'json', list: false, wide: true, default: {}, section: 'Características', hint: 'Propriedades variáveis da origem que não têm coluna própria (ex.: {"Fornecedor":"LEMONETTE","Qtd. Estoque origem":"1"}). Objeto JSON; nada aqui substitui as colunas canônicas.' },
      { name: 'descricao', label: 'Descrição comercial', type: 'textarea', maxLength: 2000, list: false, wide: true, hint: 'Texto usado no catálogo e nas propostas.', section: 'Identificação e catálogo' },
      { name: 'descricao_curta', label: 'Descrição curta', type: 'text', maxLength: 180, list: false, wide: true, section: 'Identificação e catálogo', hint: 'Uma linha — usada em listas, marketplaces e no PDV.' },
      { name: 'marca', label: 'Marca', type: 'text', maxLength: 60, list: false, search: true, section: 'Identificação e catálogo' },
      { name: 'codigo_item', label: 'Item (origem)', type: 'text', maxLength: 40, list: false, search: true, section: 'Identificação e catálogo', hint: 'Número do item na planilha de origem. Texto: preserva zeros à esquerda.' },
      { name: 'codigo_categoria', label: 'Código de categoria (origem)', type: 'text', maxLength: 40, list: false, search: true, section: 'Identificação e catálogo', hint: 'Código de categoria da planilha de origem (ex.: SOR). Não substitui a Categoria do ERP.' },
      { name: 'codigo_industria', label: 'Código da indústria', type: 'text', maxLength: 40, list: false, search: true, section: 'Identificação e catálogo', hint: 'Código do fabricante/indústria (ex.: SOR15101). Preservado como veio, em texto.' },
      { name: 'tags', label: 'Tags', type: 'text', maxLength: 240, list: false, wide: true, search: true, section: 'Identificação e catálogo', placeholder: 'verão, básico, promoção', hint: 'Separe por vírgula. Ajuda na busca e nos filtros.' },
      { name: 'observacoes_internas', label: 'Observações internas', type: 'textarea', maxLength: 2000, list: false, wide: true, section: 'Identificação e catálogo', hint: 'Nunca sai em catálogo, proposta ou nota — é só para a equipe.' },

      // ---------------- Classificação ----------------
      {
        name: 'formato', label: 'Formato', type: 'select', default: 'simples', section: 'Classificação',
        hint: 'Com variação, o produto vira um PAI e cada combinação (cor × tamanho) ganha o próprio SKU e o próprio estoque.',
        options: [
          { value: 'simples', label: 'Simples', tone: 'slate' },
          { value: 'variacao', label: 'Com variação / grade', tone: 'blue' },
          { value: 'kit', label: 'Composição / kit', tone: 'amber' },
        ],
      },
      {
        name: 'tipo', label: 'Tipo de produto', type: 'select', default: 'mercadoria', list: false, section: 'Classificação',
        options: [
          { value: 'mercadoria', label: 'Mercadoria para revenda' },
          { value: 'materia_prima', label: 'Matéria-prima' },
          { value: 'produto_acabado', label: 'Produto acabado' },
          { value: 'embalagem', label: 'Embalagem' },
          { value: 'servico', label: 'Serviço' },
          { value: 'outro', label: 'Outro' },
        ],
      },
      {
        name: 'condicao', label: 'Condição', type: 'select', default: 'novo', list: false, section: 'Classificação',
        options: [
          { value: 'novo', label: 'Novo' },
          { value: 'usado', label: 'Usado' },
          { value: 'recondicionado', label: 'Recondicionado' },
        ],
      },
      {
        name: 'producao', label: 'Produção', type: 'select', default: 'propria', list: false, section: 'Classificação',
        options: [
          { value: 'propria', label: 'Própria' },
          { value: 'terceiros', label: 'Terceiros' },
        ],
      },
      { name: 'unidade', label: 'Unidade de medida', type: 'select', default: 'un', list: false, section: 'Classificação', options: UNIDADES },
      { name: 'produto_pai_id', label: 'Produto pai', type: 'ref', ref: 'produtos', list: false, readonly: true, form: false, section: 'Classificação', hint: 'Preenchido automaticamente nas variações geradas a partir do produto pai.' },
      { name: 'variacao_chave', label: 'Variação', type: 'text', maxLength: 120, list: false, readonly: true, form: false, section: 'Classificação' },
      { name: 'variacao_tamanho_id', label: 'Tamanho da variação', type: 'ref', ref: 'tamanhos', list: false, readonly: true, form: false, section: 'Classificação' },

      // ---------------- Fiscal ----------------
      { name: 'ncm', label: 'NCM', type: 'text', maxLength: 10, list: false, placeholder: '6205.20.00', hint: 'Classificação fiscal — obrigatória na NF-e.', section: 'Fiscal' },
      { name: 'cest', label: 'CEST', type: 'text', maxLength: 10, list: false, placeholder: '28.038.00', section: 'Fiscal', hint: 'Obrigatório quando o produto está sujeito a substituição tributária.' },
      {
        name: 'origem', label: 'Origem da mercadoria', type: 'select', default: '0', list: false, section: 'Fiscal',
        options: [
          { value: '0', label: '0 — Nacional' },
          { value: '1', label: '1 — Estrangeira, importação direta' },
          { value: '2', label: '2 — Estrangeira, adquirida no mercado interno' },
          { value: '3', label: '3 — Nacional, conteúdo de importação > 40%' },
          { value: '4', label: '4 — Nacional, processos produtivos básicos' },
          { value: '5', label: '5 — Nacional, conteúdo de importação <= 40%' },
          { value: '6', label: '6 — Estrangeira, importação direta sem similar nacional' },
          { value: '7', label: '7 — Estrangeira, mercado interno sem similar nacional' },
          { value: '8', label: '8 — Nacional, conteúdo de importação > 70%' },
        ],
      },
      { name: 'cfop_saida', label: 'CFOP padrão de saída', type: 'text', maxLength: 4, list: false, section: 'Fiscal', placeholder: '5102', pattern: '^(|[0-9]{4})$', patternMessage: 'CFOP tem 4 dígitos (ex.: 5102)', hint: 'Deixe vazio para usar a regra fiscal da empresa.' },
      { name: 'icms_cst', label: 'CST/CSOSN do ICMS', type: 'text', maxLength: 4, list: false, section: 'Fiscal' },
      { name: 'icms_aliquota', label: 'ICMS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Fiscal' },
      { name: 'pis_cst', label: 'CST do PIS', type: 'text', maxLength: 3, list: false, section: 'Fiscal' },
      { name: 'pis_aliquota', label: 'PIS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Fiscal' },
      { name: 'cofins_cst', label: 'CST do COFINS', type: 'text', maxLength: 3, list: false, section: 'Fiscal' },
      { name: 'cofins_aliquota', label: 'COFINS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Fiscal' },
      { name: 'ipi_cst', label: 'CST do IPI', type: 'text', maxLength: 3, list: false, section: 'Fiscal' },
      { name: 'ipi_aliquota', label: 'IPI (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Fiscal' },
      { name: 'gtin_tributario', label: 'GTIN tributário', type: 'text', gtin: true, maxLength: 14, list: false, section: 'Fiscal', pattern: '^(|\\d{8}|\\d{12,14})$', patternMessage: 'Informe 8, 12, 13 ou 14 dígitos', hint: 'Normalmente igual ao GTIN/EAN; difere em produtos vendidos por fração ou caixa.' },

      // ---------------- Logística ----------------
      { name: 'peso_g', label: 'Peso (g) — legado', type: 'integer', min: 0, list: false, form: false, section: 'Logística' },
      { name: 'peso_liquido_g', label: 'Peso líquido (g)', type: 'integer', min: 0, list: false, section: 'Logística' },
      { name: 'peso_bruto_g', label: 'Peso bruto (g)', type: 'integer', min: 0, list: false, section: 'Logística', hint: 'Com embalagem — é este que a transportadora cobra.' },
      { name: 'largura_mm', label: 'Largura (mm)', type: 'integer', min: 0, list: false, section: 'Logística' },
      { name: 'altura_mm', label: 'Altura (mm)', type: 'integer', min: 0, list: false, section: 'Logística' },
      { name: 'profundidade_mm', label: 'Profundidade (mm)', type: 'integer', min: 0, list: false, section: 'Logística' },
      { name: 'volumes', label: 'Volumes', type: 'integer', min: 1, default: 1, list: false, section: 'Logística' },
      { name: 'itens_por_caixa', label: 'Itens por caixa', type: 'integer', min: 0, list: false, section: 'Logística' },

      // ---------------- Estoque e suprimento ----------------
      { name: 'estoque_min', label: 'Estoque mínimo', type: 'integer', min: 0, default: 0, list: false, section: 'Estoque e suprimento', hint: 'Dispara alerta e alimenta a sugestão de compra.' },
      { name: 'estoque_max', label: 'Estoque máximo', type: 'integer', min: 0, list: false, section: 'Estoque e suprimento', hint: 'Teto de reposição. Precisa ser maior ou igual ao mínimo.' },
      // REPOSIÇÃO (0107): o mínimo é ALERTA; a segurança é o PISO que a sugestão
      // usa para repor. Lote mínimo/múltiplo respeitam a caixa fechada do
      // fornecedor. Lead time próprio cobre o produto cujo fornecedor não tem
      // prazo cadastrado. Todos nascem neutros — a sugestão só muda se o gestor
      // configurar.
      { name: 'estoque_seguranca', label: 'Estoque de segurança', type: 'integer', min: 0, default: 0, list: false, section: 'Estoque e suprimento', hint: 'Piso de reposição (colchão). Diferente do mínimo, que é só alerta.' },
      { name: 'lote_minimo_compra', label: 'Lote mínimo de compra', type: 'integer', min: 1, default: 1, list: false, section: 'Estoque e suprimento', hint: 'Menor quantidade que o fornecedor despacha. A sugestão nunca fica abaixo disso.' },
      { name: 'multiplo_compra', label: 'Múltiplo de compra', type: 'integer', min: 1, default: 1, list: false, section: 'Estoque e suprimento', hint: 'A sugestão é arredondada para cima neste múltiplo (caixa fechada).' },
      { name: 'lead_time_dias', label: 'Lead time (dias)', type: 'integer', min: 0, list: false, section: 'Estoque e suprimento', hint: 'Prazo de entrega do fornecedor principal. Vazio = herda o prazo do fornecedor da última compra.' },
      { name: 'localizacao', label: 'Localização física', type: 'text', maxLength: 60, list: false, section: 'Estoque e suprimento', placeholder: 'Corredor B, prateleira 3' },
      { name: 'fornecedor_id', label: 'Fornecedor principal', type: 'ref', ref: 'fornecedores', list: false, search: true, section: 'Estoque e suprimento' },
      { name: 'codigo_fornecedor', label: 'Código no fornecedor', type: 'text', maxLength: 60, list: false, search: true, section: 'Estoque e suprimento', hint: 'Usado no de-para da NF-e de entrada.' },
      { name: 'custo_habitual', label: 'Custo habitual', type: 'money', min: 0, default: 0, list: false, section: 'Estoque e suprimento', hint: 'Referência de compra. O custo que valoriza o estoque continua sendo “Custo unitário”.' },

      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    // Busca da LISTAGEM: o que o operador tem em mãos para achar a peça — SKU,
    // nome, código de barras, referência do fornecedor e a classificação que
    // ele vê na tela (categoria, coleção, cor, grade, marca). Não inclui texto
    // longo (descrição, observações internas) nem NCM: são dados que não
    // identificam a peça e encheriam a busca de falso-positivo.
    searchFields: [
      'sku',
      'nome',
      'codigo_barras',
      'codigo_fornecedor',
      'variacao_chave',
      'marca',
      { ref: 'categorias', field: 'nome' },
      { ref: 'colecoes', field: 'nome' },
      { ref: 'cores', field: 'nome' },
      { ref: 'grades', field: 'nome' },
    ],
    // Filtros da LISTAGEM: todos aplicados no servidor, na ordem em que o
    // operador procura a peça. `preco_venda` entra como faixa (mín/máx) — o
    // campo é numérico e o servidor monta `>= / <=`.
    filterFields: [
      'categoria_id',
      'colecao_id',
      'cor_id',
      'grade_id',
      'formato',
      'ativo',
      'fornecedor_id',
      'preco_venda',
    ],
  },

  // Componentes de um produto formato='kit'.
  produto_composicao: {
    key: 'produto_composicao',
    table: 'produto_composicao',
    label: 'Composição do produto',
    singular: 'Componente',
    labelFields: ['id'],
    internal: true,
    empresa: true,
    ops: ALL_OPS,
    fields: [
      { name: 'produto_id', label: 'Kit', type: 'ref', ref: 'produtos', required: true },
      { name: 'componente_id', label: 'Componente', type: 'ref', ref: 'produtos', required: true },
      { name: 'quantidade', label: 'Quantidade', type: 'number', required: true, min: 0.001, default: 1 },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },

  // Regras fiscais — a camada extensível que evita alíquota hardcoded.
  regras_fiscais: {
    key: 'regras_fiscais',
    table: 'regras_fiscais',
    label: 'Regras fiscais',
    singular: 'Regra fiscal',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Regras resolvem a tributação da NF-e/NFC-e quando o produto não define a sua. Os campos em branco são CURINGA (valem para tudo). O motor aplica a regra MAIS ESPECÍFICA: maior prioridade, depois NCM mais longo, depois UF específica antes de curinga. Nada aqui altera o cálculo de margem do módulo 1. MEU NEGÓCIOS, que continua usando as Alíquotas por NCM.',
    fields: [
      { name: 'nome', label: 'Nome da regra', type: 'text', required: true, search: true, maxLength: 120, wide: true, placeholder: 'Venda interna SP — vestuário' },
      { name: 'ncm', label: 'NCM (prefixo)', type: 'text', maxLength: 8, search: true, section: 'Quando aplicar', pattern: '^(|[0-9]{2,8})$', patternMessage: 'Use de 2 a 8 dígitos, ou deixe vazio', hint: 'Vazio = qualquer NCM.' },
      { name: 'uf_destino', label: 'UF de destino', type: 'uf', section: 'Quando aplicar', hint: 'Vazio = qualquer UF.' },
      { name: 'operacao', label: 'Operação', type: 'select', required: true, default: 'saida', section: 'Quando aplicar', options: [ { value: 'saida', label: 'Saída' }, { value: 'entrada', label: 'Entrada' } ] },
      { name: 'modelo', label: 'Modelo do documento', type: 'select', section: 'Quando aplicar', options: [ { value: '55', label: 'NF-e (55)' }, { value: '65', label: 'NFC-e (65)' } ], hint: 'Vazio = vale para os dois.' },
      { name: 'consumidor_final', label: 'Somente consumidor final', type: 'boolean', list: false, section: 'Quando aplicar' },
      { name: 'regime', label: 'Regime tributário (CRT)', type: 'select', list: false, section: 'Quando aplicar', options: [ { value: '1', label: '1 — Simples Nacional' }, { value: '2', label: '2 — Simples Nacional, excesso de sublimite' }, { value: '3', label: '3 — Regime normal' } ] },
      { name: 'cfop', label: 'CFOP', type: 'text', maxLength: 4, section: 'Resultado', pattern: '^(|[0-9]{4})$', patternMessage: 'CFOP tem 4 dígitos' },
      { name: 'icms_cst', label: 'CST do ICMS', type: 'text', maxLength: 3, list: false, section: 'Resultado' },
      { name: 'csosn', label: 'CSOSN (Simples)', type: 'text', maxLength: 4, list: false, section: 'Resultado' },
      { name: 'icms_aliquota', label: 'ICMS (%)', type: 'percent', min: 0, max: 100, section: 'Resultado' },
      { name: 'icms_reducao_pct', label: 'Redução da base de ICMS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Resultado' },
      { name: 'icms_mod_bc', label: 'Modalidade da base do ICMS', type: 'text', maxLength: 2, list: false, section: 'Resultado' },
      { name: 'pis_cst', label: 'CST do PIS', type: 'text', maxLength: 3, list: false, section: 'Resultado' },
      { name: 'pis_aliquota', label: 'PIS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Resultado' },
      { name: 'cofins_cst', label: 'CST do COFINS', type: 'text', maxLength: 3, list: false, section: 'Resultado' },
      { name: 'cofins_aliquota', label: 'COFINS (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Resultado' },
      { name: 'ipi_cst', label: 'CST do IPI', type: 'text', maxLength: 3, list: false, section: 'Resultado' },
      { name: 'ipi_aliquota', label: 'IPI (%)', type: 'percent', min: 0, max: 100, list: false, section: 'Resultado' },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, section: 'Governança', hint: 'Maior vence. Use para forçar uma exceção sobre a regra geral.' },
      { name: 'vigencia_inicio', label: 'Vigência — início', type: 'date', list: false, section: 'Governança' },
      { name: 'vigencia_fim', label: 'Vigência — fim', type: 'date', list: false, section: 'Governança' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true, section: 'Governança' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'prioridade', dir: 'desc' },
  },

  // Registro VERSIONADO de leiautes SPED/EFD (migration 0115, Fase 9.5).
  // Tabela de REFERÊNCIA GLOBAL (não é dado de empresa): diz qual COD_VER é
  // válido em cada período. Só leitura pelo CRUD genérico — a carga é a
  // migração versionada. Escrita por empresa não faz sentido aqui.
  fiscal_layouts: {
    key: 'fiscal_layouts',
    table: 'fiscal_layouts',
    label: 'Leiautes fiscais (SPED/EFD)',
    singular: 'Leiaute fiscal',
    labelFields: ['sistema', 'codigo_versao'],
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice:
      'Tabela de referência versionada: cada linha diz o código COD_VER, a versão do leiaute, o ato normativo que a instituiu e a vigência. Fonte oficial em fonte_url. NÃO gera, assina nem transmite arquivo fiscal — apenas governa qual versão vale em cada período.',
    fields: [
      { name: 'sistema', label: 'Sistema', type: 'text', readonly: true, search: true },
      { name: 'codigo_versao', label: 'Código (COD_VER)', type: 'text', readonly: true, search: true },
      { name: 'versao_leiaute', label: 'Versão do leiaute', type: 'text', readonly: true },
      { name: 'ato_normativo', label: 'Ato normativo', type: 'text', readonly: true },
      { name: 'vigencia_inicio', label: 'Vigência — início', type: 'date', readonly: true },
      { name: 'vigencia_fim', label: 'Vigência — fim', type: 'date', readonly: true },
      { name: 'fonte_url', label: 'Fonte oficial', type: 'text', readonly: true },
      { name: 'consultado_em', label: 'Consultado em', type: 'date', readonly: true },
      { name: 'registros', label: 'Registros do leiaute', type: 'json', list: false, form: false, readonly: true },
      ativo,
      // Referência global semeada por migração: só `criado_em` (não há
      // `atualizado_em` — a linha não é editada pelo CRUD).
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false },
    ],
    orderBy: { field: 'sistema', dir: 'asc' },
  },

  // Configuração de emissão por empresa. Os tokens ficam CIFRADOS e nunca
  // voltam pela API — por isso só a API dedicada (/api/fiscal/config) escreve
  // aqui; o CRUD genérico fica fora de alcance (internal).
  empresa_fiscal_config: {
    key: 'empresa_fiscal_config',
    table: 'empresa_fiscal_config',
    label: 'Configuração fiscal',
    singular: 'Configuração fiscal',
    labelFields: ['provider'],
    ops: { create: false, update: false, delete: false },
    internal: true,
    adminOnly: true,
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'ref', ref: 'empresas' },
      { name: 'provider', label: 'Provedor', type: 'text', maxLength: 20 },
      { name: 'ambiente', label: 'Ambiente', type: 'text', maxLength: 20 },
      { name: 'provider_base_url', label: 'URL base', type: 'text', maxLength: 200 },
      // Colunas de segredo: declaradas para que a camada de persistência saiba
      // gravá-las, mas inalcançáveis pela API — o recurso é `internal` e
      // `ops` nega tudo. Só `fiscal.ts` lê, e ele devolve apenas a máscara.
      { name: 'provider_token_cifrado', label: 'Token do provedor (cifrado)', type: 'text', list: false, form: false },
      { name: 'certificado_senha_cifrada', label: 'Senha do certificado (cifrada)', type: 'text', list: false, form: false },
      { name: 'csc_token_cifrado', label: 'CSC (cifrado)', type: 'text', list: false, form: false },
      { name: 'certificado_ref', label: 'Referência do certificado', type: 'text', maxLength: 200 },
      { name: 'certificado_validade', label: 'Validade do certificado', type: 'date' },
      { name: 'csc_id', label: 'ID do CSC', type: 'text', maxLength: 20 },
      { name: 'serie_nfe', label: 'Série NF-e', type: 'integer' },
      { name: 'proximo_numero_nfe', label: 'Próximo número NF-e', type: 'integer' },
      { name: 'serie_nfce', label: 'Série NFC-e', type: 'integer' },
      { name: 'proximo_numero_nfce', label: 'Próximo número NFC-e', type: 'integer' },
      { name: 'natureza_operacao_padrao', label: 'Natureza da operação padrão', type: 'text', maxLength: 120 },
      { name: 'cfop_padrao_dentro_uf', label: 'CFOP dentro do estado', type: 'text', maxLength: 4 },
      { name: 'cfop_padrao_fora_uf', label: 'CFOP fora do estado', type: 'text', maxLength: 4 },
      { name: 'habilitado', label: 'Emissão habilitada', type: 'boolean' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'empresa_id', dir: 'asc' },
  },

  // Documentos fiscais: leitura pela UI, escrita SÓ pela máquina de estados
  // de fiscal.ts. Por isso `ops` nega create/update/delete no CRUD genérico.
  documentos_fiscais: {
    key: 'documentos_fiscais',
    table: 'documentos_fiscais',
    label: 'Documentos fiscais',
    singular: 'Documento fiscal',
    labelFields: ['numero'],
    empresa: true,
    ops: { create: false, update: false, delete: false },
    notice:
      'Somente leitura. O documento é criado e alterado pelo fluxo de emissão (Venda → Emitir NF-e). Status “autorizado” só existe com chave e protocolo devolvidos pela SEFAZ através do provedor.',
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', search: true },
      { name: 'modelo', label: 'Modelo', type: 'select', options: [ { value: '55', label: 'NF-e (55)' }, { value: '65', label: 'NFC-e (65)' } ] },
      { name: 'operacao', label: 'Operação', type: 'select', options: [ { value: 'saida', label: 'Saída' }, { value: 'entrada', label: 'Entrada' } ] },
      { name: 'natureza_operacao', label: 'Natureza da operação', type: 'text', maxLength: 120, list: false },
      {
        name: 'status', label: 'Status', type: 'select',
        options: [
          { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'processando', label: 'Processando', tone: 'blue' },
          { value: 'autorizado', label: 'Autorizado', tone: 'green' },
          { value: 'rejeitado', label: 'Rejeitado', tone: 'red' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
          { value: 'inutilizado', label: 'Inutilizado', tone: 'slate' },
          { value: 'erro', label: 'Erro', tone: 'red' },
        ],
      },
      { name: 'motivo', label: 'Motivo', type: 'textarea', list: false, wide: true },
      { name: 'serie', label: 'Série', type: 'integer' },
      { name: 'numero', label: 'Número', type: 'integer', search: true },
      { name: 'chave_acesso', label: 'Chave de acesso', type: 'text', maxLength: 44, search: true, wide: true },
      { name: 'protocolo', label: 'Protocolo', type: 'text', maxLength: 40, list: false },
      { name: 'autorizado_em', label: 'Autorizado em', type: 'datetime' },
      { name: 'cancelado_em', label: 'Cancelado em', type: 'datetime', list: false },
      { name: 'cancelamento_protocolo', label: 'Protocolo do cancelamento', type: 'text', maxLength: 40, list: false },
      { name: 'cancelamento_justificativa', label: 'Justificativa do cancelamento', type: 'textarea', list: false, wide: true },
      { name: 'provider', label: 'Provedor', type: 'text', maxLength: 20 },
      { name: 'provider_ref', label: 'Referência no provedor', type: 'text', maxLength: 120, list: false },
      { name: 'ambiente', label: 'Ambiente', type: 'select', options: [ { value: 'homologacao', label: 'Homologação', tone: 'amber' }, { value: 'producao', label: 'Produção', tone: 'green' } ] },
      { name: 'danfe_url', label: 'DANFE', type: 'text', maxLength: 400, list: false },
      { name: 'valor_produtos', label: 'Produtos', type: 'money', list: false },
      { name: 'valor_frete', label: 'Frete', type: 'money', list: false },
      { name: 'valor_desconto', label: 'Desconto', type: 'money', list: false },
      { name: 'valor_total', label: 'Total', type: 'money' },
      { name: 'valor_icms', label: 'ICMS', type: 'money', list: false },
      { name: 'valor_pis', label: 'PIS', type: 'money', list: false },
      { name: 'valor_cofins', label: 'COFINS', type: 'money', list: false },
      { name: 'valor_ipi', label: 'IPI', type: 'money', list: false },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', list: false },
      { name: 'estoque_baixado_em', label: 'Estoque baixado em', type: 'datetime', list: false },
      { name: 'financeiro_lancado_em', label: 'Financeiro lançado em', type: 'datetime', list: false },
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 120, list: false },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', list: false },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  documentos_fiscais_eventos: {
    key: 'documentos_fiscais_eventos',
    table: 'documentos_fiscais_eventos',
    label: 'Eventos do documento fiscal',
    singular: 'Evento fiscal',
    labelFields: ['evento'],
    empresa: true,
    ops: { create: false, update: false, delete: false },
    internal: true,
    fields: [
      { name: 'documento_id', label: 'Documento', type: 'ref', ref: 'documentos_fiscais', required: true },
      { name: 'de_status', label: 'De', type: 'text', maxLength: 20 },
      { name: 'para_status', label: 'Para', type: 'text', maxLength: 20, required: true },
      { name: 'evento', label: 'Evento', type: 'text', maxLength: 20, required: true },
      { name: 'mensagem', label: 'Mensagem', type: 'textarea', wide: true },
      // `documentos_fiscais_eventos.payload` é JSONB e `registrarEvento`
      // (fiscal.ts) grava a resposta do provedor já serializada. Era o mesmo
      // `textarea` sobre JSONB do P0-02 — agora o recurso diz a verdade sobre a
      // coluna. O corte de 20.000 caracteres no write path é dívida aberta
      // (JSON truncado é JSON inválido): registrada como P1-12 em
      // docs/RELATORIO-ERP-ONLY.md §11, endereçada em ERP-05 (Fiscal).
      { name: 'payload', label: 'Resposta do provedor', type: 'json', list: false, wide: true },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  inutilizacoes_fiscais: {
    key: 'inutilizacoes_fiscais',
    table: 'inutilizacoes_fiscais',
    label: 'Inutilizações de numeração',
    singular: 'Inutilização',
    labelFields: ['serie'],
    empresa: true,
    ops: { create: false, update: false, delete: false },
    minPerfil: 'gerente',
    notice:
      'Inutilizar comunica à SEFAZ que uma faixa de numeração não será usada. É uma obrigação acessória — a solicitação é feita em Fiscal → Inutilizar numeração.',
    fields: [
      { name: 'modelo', label: 'Modelo', type: 'select', options: [ { value: '55', label: 'NF-e (55)' }, { value: '65', label: 'NFC-e (65)' } ] },
      { name: 'serie', label: 'Série', type: 'integer', required: true },
      { name: 'numero_inicial', label: 'Número inicial', type: 'integer', required: true },
      { name: 'numero_final', label: 'Número final', type: 'integer', required: true },
      { name: 'justificativa', label: 'Justificativa', type: 'textarea', required: true, maxLength: 255, wide: true, hint: 'Mínimo de 15 caracteres, exigência da SEFAZ.' },
      { name: 'ambiente', label: 'Ambiente', type: 'text', maxLength: 20 },
      { name: 'status', label: 'Status', type: 'select', options: [ { value: 'pendente', label: 'Pendente', tone: 'amber' }, { value: 'homologado', label: 'Homologado', tone: 'green' }, { value: 'rejeitado', label: 'Rejeitado', tone: 'red' }, { value: 'erro', label: 'Erro', tone: 'red' } ] },
      { name: 'protocolo', label: 'Protocolo', type: 'text', maxLength: 40 },
      { name: 'motivo', label: 'Motivo', type: 'textarea', list: false, wide: true },
      { name: 'provider', label: 'Provedor', type: 'text', maxLength: 20 },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', list: false },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Estoque
  // ----------------------------------------------------------------
  estoques: {
    key: 'estoques',
    empresa: true,
    table: 'estoques',
    label: 'Estoque Físico',
    singular: 'Saldo de estoque',
    labelFields: ['local'],
    ops: ALL_OPS,
    notice:
      'Alterar a quantidade aqui gera automaticamente uma movimentação do tipo "ajuste". Para entradas e saídas do dia a dia use o módulo Movimentações.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'local', label: 'Local', type: 'text', search: true, maxLength: 60, placeholder: 'loja, expedição, facção...', list: false, hint: 'Preenchido automaticamente pelo seletor de local. Deixe em branco para usar o Local padrão.' },
      { name: 'local_id', label: 'Local', type: 'ref', ref: 'locais', search: true, hint: 'Use o cadastro de Locais em vez de digitar texto livre.' },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, default: 0 },
      { name: 'estoque_min', label: 'Estoque mínimo', type: 'integer', min: 0, default: 0, hint: 'Abaixo disso o item entra em alerta no Dashboard.' },
      ...auditFields,
    ],
    orderBy: { field: 'produto_id', dir: 'asc' },
  },

  movimentacoes: {
    key: 'movimentacoes',
    empresa: true,
    table: 'movimentacoes',
    label: 'Movimentações',
    singular: 'Movimentação',
    labelFields: ['tipo'],
    ops: { create: true, update: false, delete: false },
    notice:
      'Toda movimentação atualiza o saldo do Estoque Físico e é imutável. "Transferência" move peças entre locais em um único lançamento. Para corrigir, faça o lançamento inverso.',
    fields: [
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'entrada',
        options: [
          { value: 'entrada', label: 'Entrada', tone: 'green' },
          { value: 'saida', label: 'Saída', tone: 'red' },
          { value: 'transferencia', label: 'Transferência', tone: 'blue' },
          { value: 'ajuste', label: 'Ajuste', tone: 'amber' },
        ],
      },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'local', label: 'Local de origem', type: 'text', maxLength: 60, list: false, hint: 'Preenchido automaticamente pelo seletor de local. Deixe em branco para usar o Local padrão.' },
      { name: 'local_id', label: 'Local de origem', type: 'ref', ref: 'locais', search: true, hint: 'Use o cadastro de Locais em vez de digitar texto livre.' },
      { name: 'local_destino', label: 'Local de destino', type: 'text', maxLength: 60, list: false, hint: 'Obrigatório em transferências.' },
      { name: 'local_destino_id', label: 'Local de destino', type: 'ref', ref: 'locais', hint: 'Obrigatório em transferências.' },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, hint: 'Entrada: positivo (aumenta). Saída/transferência: positivo (diminui). Ajuste: positivo para acrescentar, negativo para reduzir.' },
      { name: 'motivo', label: 'Motivo', type: 'text', search: true, maxLength: 200, wide: true },
      { name: 'compra_id', label: 'Compra', type: 'integer', list: false },
      // E4.2.1 (GAP-ESTQ-VENDA-ID): vínculo CANÔNICO com a venda. Preenchido só pelo
      // faturamento, pela entrada de devolução e pelo estorno. Lançamento manual com
      // este campo é recusado (validarReferenciasMovimentacaoManual). Histórico = NULL.
      { name: 'venda_id', label: 'Venda', type: 'integer', list: false, hint: 'Preenchido automaticamente pelo faturamento, devolução ou estorno.' },
      // E3.1 (GAP-COMP-CUSTOS): vínculo com o recebimento e com a linha da compra.
      // Sem eles, o estorno de um produto recebido em dois lotes de preço
      // diferente não tem como saber qual preço desfazer.
      { name: 'recebimento_id', label: 'Recebimento', type: 'ref', ref: 'compra_recebimentos', list: false, hint: 'Preenchido automaticamente quando a entrada vem de um recebimento de compra.' },
      { name: 'item_compra_id', label: 'Item da compra', type: 'ref', ref: 'itens_compra', list: false },
      { name: 'custo_unitario', label: 'Custo unitário', type: 'money', min: 0, list: false, hint: 'Custo efetivo da entrada (preço + frete rateado + imposto que compõe custo). Base do estorno.' },
      // Rastreabilidade por lote (0106): opcional. Preenchido pelo recebimento de
      // compra e pela devolução; aceito também no lançamento manual com lote.
      { name: 'lote_id', label: 'Lote', type: 'ref', ref: 'lotes', search: true, hint: 'Lote físico (opcional). A saída de um lote não é bloqueada por validade — o controle é informativo.' },
      // E2: vínculo FORMAL com a OP. Antes a entrada de produto acabado só era
      // achada pelo texto do motivo ('Produção concluída — OP #N'); o motivo
      // continua sendo escrito para leitura, mas o vínculo agora é a FK.
      { name: 'ordem_id', label: 'Ordem de fabricação', type: 'ref', ref: 'ordens', search: true, hint: 'Preenchido automaticamente quando a movimentação vem de uma OP.' },
      { name: 'estornado', label: 'Estornado', type: 'boolean', default: false, list: false },
      { name: 'estornado_em', label: 'Estornado em', type: 'datetime', list: false },
      { name: 'estornado_por', label: 'Estornado por', type: 'text', list: false },
      { name: 'movimentacao_estorno_id', label: 'Movimentação de estorno', type: 'ref', ref: 'movimentacoes', list: false },
      { name: 'devolucao_fornecedor_id', label: 'Devolução ao fornecedor', type: 'integer', readonly: true, list: false, form: false },
      { name: 'data', label: 'Data', type: 'datetime', readonly: true },
      { name: 'inventario_id', label: 'Inventário de origem', type: 'ref', ref: 'inventarios', readonly: true, list: false },
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Produção
  // ----------------------------------------------------------------
  /**
   * RECURSOS PRODUTIVOS (PRODUÇÃO 3.0) — onde a peça é feita.
   *
   * Cadastro POR EMPRESA com a capacidade DIÁRIA informada pela engenharia
   * (peças/dia), eficiência e dias úteis/semana. A capacidade é dado de
   * entrada; a CARGA e a OCUPAÇÃO são calculadas das OPs alocadas e nunca
   * gravadas aqui (ver server/src/producaoCapacidade.ts).
   */
  producao_recursos: {
    key: 'producao_recursos',
    table: 'producao_recursos',
    empresa: true,
    label: 'Recursos de produção',
    singular: 'Recurso de produção',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'A capacidade aqui é a CAPACIDADE INFORMADA (peças/dia). A carga e a ocupação são calculadas das ordens alocadas a este recurso — não se digitam.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'costura',
        options: [
          { value: 'corte', label: 'Corte' },
          { value: 'costura', label: 'Costura' },
          { value: 'estamparia', label: 'Estamparia' },
          { value: 'bordado', label: 'Bordado' },
          { value: 'acabamento', label: 'Acabamento' },
          { value: 'embalagem', label: 'Embalagem' },
          { value: 'faccao', label: 'Facção' },
          { value: 'outro', label: 'Outro' },
        ],
      },
      { name: 'capacidade_diaria', label: 'Capacidade diária (peças)', type: 'integer', required: true, min: 0, default: 0, hint: 'Quantas peças o recurso entrega por dia útil, na prática.' },
      { name: 'eficiencia_pct', label: 'Eficiência (%)', type: 'number', min: 0, max: 200, default: 100, hint: 'Desconto de realidade sobre a capacidade nominal (paradas, setup, retrabalho).' },
      { name: 'dias_uteis_semana', label: 'Dias úteis por semana', type: 'integer', min: 1, max: 7, default: 5 },
      { name: 'local_id', label: 'Local', type: 'ref', ref: 'locais' },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 1000, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['tipo', 'ativo'],
  },

  terceiros_operacionais: {
    key: 'terceiros_operacionais', table: 'terceiros_operacionais', empresa: true,
    label: 'Terceiros operacionais', singular: 'Terceiro operacional', labelFields: ['nome'],
    ops: { create: true, update: true, delete: false }, minPerfil: 'gerente',
    notice: 'Cadastro de facções/terceiros responsáveis por etapas produtivas e custódia. O cadastro não mantém saldo nem altera estoque.',
    fields: [
      { name: 'nome', label: 'Nome / razão social', type: 'text', required: true, search: true, maxLength: 180 },
      { name: 'documento', label: 'Documento (opcional)', type: 'text', maxLength: 20, hint: 'Identificador informado pela empresa; não determina enquadramento fiscal.' },
      { name: 'contato', label: 'Contato', type: 'text', maxLength: 120 },
      { name: 'telefone', label: 'Telefone', type: 'phone' },
      { name: 'email', label: 'E-mail', type: 'email' },
      { name: 'fornecedor_id', label: 'Fornecedor vinculado (opcional)', type: 'ref', ref: 'fornecedores', search: true },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },
  terceirizacao_eventos: {
    key: 'terceirizacao_eventos', table: 'terceirizacao_eventos', empresa: true,
    label: 'Eventos de custódia e faccionamento', singular: 'Evento de custódia', labelFields: ['id'],
    internal: true, ops: READ_ONLY,
    fields: [
      { name: 'ordem_id', label: 'OP', type: 'ref', ref: 'ordens', readonly: true },
      { name: 'terceiro_id', label: 'Terceiro', type: 'ref', ref: 'terceiros_operacionais', readonly: true },
      { name: 'evento', label: 'Evento', type: 'text', readonly: true },
      { name: 'tipo_material', label: 'Tipo de material', type: 'text', readonly: true },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', readonly: true },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', readonly: true },
      { name: 'proprietario_tipo', label: 'Tipo de proprietário', type: 'text', readonly: true },
      { name: 'proprietario_terceiro_id', label: 'Terceiro proprietário', type: 'ref', ref: 'terceiros_operacionais', readonly: true },
      { name: 'custodiante_anterior_tipo', label: 'Custodiante anterior', type: 'text', readonly: true },
      { name: 'custodiante_anterior_terceiro_id', label: 'Terceiro custodiante anterior', type: 'ref', ref: 'terceiros_operacionais', readonly: true },
      { name: 'custodiante_novo_tipo', label: 'Novo custodiante', type: 'text', readonly: true },
      { name: 'custodiante_novo_terceiro_id', label: 'Terceiro novo custodiante', type: 'ref', ref: 'terceiros_operacionais', readonly: true },
      { name: 'quantidade', label: 'Quantidade', type: 'number', readonly: true },
      { name: 'unidade', label: 'Unidade', type: 'text', readonly: true },
      { name: 'referencia_evento_id', label: 'Evento relacionado', type: 'ref', ref: 'terceirizacao_eventos', readonly: true },
      { name: 'movimentacao_insumo_id', label: 'Movimentação de insumo', type: 'ref', ref: 'movimentacoes_insumos', readonly: true },
      { name: 'apontamento_id', label: 'Apontamento de OP', type: 'ref', ref: 'ordens_apontamentos', readonly: true },
      { name: 'idempotency_key', label: 'Chave idempotente', type: 'text', readonly: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', readonly: true },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'criado_em', label: 'Registrado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },

  ordens: {
    key: 'ordens',
    empresa: true,
    table: 'ordens_fabricacao',
    label: 'Ordens de Fabricação',
    singular: 'Ordem de fabricação',
    labelFields: ['id'],
    ops: ALL_OPS,
    detail: true,
    notice:
      'OP "por tamanho": uma OP para um único tamanho. OP "por grade": quantidades de PP a GG na mesma OP. Ao concluir, as peças entram no Estoque Físico (no Local padrão) e o consumo de insumos da ficha técnica é baixado.',
    fields: [
      { name: 'reservas_componentes', label: 'Componentes reservados', type: 'json', readonly: true, form: false, list: false },
      { name: 'demanda_item_id', label: 'Item de demanda', type: 'integer', readonly: true, form: false, list: false },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      {
        name: 'tipo',
        label: 'Tipo de OP',
        type: 'select',
        required: true,
        default: 'tamanho',
        options: [
          { value: 'tamanho', label: 'Por tamanho' },
          { value: 'grade', label: 'Por grade (PP–GG)' },
        ],
      },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos', search: true, hint: 'Obrigatório em OP "por tamanho".' },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', min: 1, hint: 'Obrigatório em OP "por tamanho".' },
      // PRODUÇÃO 3.0: alocação no recurso produtivo. Opcional de propósito —
      // OP sem recurso continua válida e aparece como "sem recurso" na
      // capacidade (esconder isso faria o gargalo parecer menor).
      { name: 'recurso_id', label: 'Recurso produtivo', type: 'ref', ref: 'producao_recursos', search: true, hint: 'Onde a peça será feita. Usado para calcular carga e gargalo.' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'planejada',
        options: [
          { value: 'planejada', label: 'Planejada', tone: 'slate' },
          { value: 'liberada', label: 'Liberada', tone: 'amber' },
          { value: 'em_producao', label: 'Em produção', tone: 'blue' },
          { value: 'parcial', label: 'Parcial', tone: 'blue' },
          { value: 'concluida', label: 'Concluída', tone: 'green' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
        hint: 'Fluxo: planejada → liberada → em produção → parcial → concluída. Use os botões da ficha da OP; trocar o status à mão também é válido, mas a transição é conferida no servidor.',
      },
      {
        name: 'etapa',
        label: 'Etapa',
        type: 'select',
        options: [
          { value: 'corte', label: 'Corte', tone: 'slate' },
          { value: 'costura', label: 'Costura', tone: 'blue' },
          { value: 'acabamento', label: 'Acabamento', tone: 'amber' },
          { value: 'revisao', label: 'Revisão', tone: 'green' },
        ],
      },
      { name: 'faccao', label: 'Facção', type: 'text', maxLength: 80, search: true, placeholder: 'Facção responsável (opcional)' },
      { name: 'terceiro_id', label: 'Terceiro / facção', type: 'ref', ref: 'terceiros_operacionais', search: true, hint: 'Vínculo estruturado para rastrear proprietário, custódia, materiais e eventos da OP.' },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true, hint: 'Quem responde pela OP no chão de fábrica.' },
      { name: 'local_producao_id', label: 'Local de produção', type: 'ref', ref: 'locais', hint: 'Onde a peça é produzida. A entrada de produto acabado usa este local; sem ele, usa o Local padrão.' },
      { name: 'inicio', label: 'Início', type: 'date' },
      { name: 'previsao', label: 'Previsão de entrega', type: 'date' },
      // ---- E2: produção, perdas e custo. Tudo readonly — quem escreve é o
      // fluxo (liberar / apontar / concluir), nunca o formulário. Editar à mão
      // descolaria o número do estoque e das movimentações que o sustentam.
      { name: 'quantidade_produzida', label: 'Produzido', type: 'integer', readonly: true, default: 0, hint: 'Peças boas apontadas (soma dos apontamentos).' },
      { name: 'quantidade_perdida', label: 'Perdido', type: 'integer', readonly: true, default: 0, hint: 'Peças refugadas: consumiram insumo e não entraram no estoque.' },
      { name: 'custo_previsto', label: 'Custo previsto', type: 'money', readonly: true, form: false, hint: 'Gravado na liberação: peças planejadas × custo da ficha técnica naquele momento.' },
      { name: 'custo_real', label: 'Custo real', type: 'money', readonly: true, hint: 'Insumos realmente baixados + mão de obra e indiretos reconhecidos.' },
      { name: 'liberada_em', label: 'Liberada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'liberada_por', label: 'Liberada por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'iniciada_em', label: 'Iniciada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'concluida_em', label: 'Concluída em', type: 'datetime', readonly: true, form: false },
      { name: 'cancelada_em', label: 'Cancelada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'cancelada_por', label: 'Cancelada por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'motivo_cancelamento', label: 'Motivo do cancelamento', type: 'textarea', maxLength: 500, readonly: true, form: false, wide: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  fichas: {
    key: 'fichas',
    empresa: true,
    table: 'fichas_tecnicas',
    label: 'Ficha Técnica / BOM',
    singular: 'Ficha técnica',
    labelFields: ['id'],
    ops: ALL_OPS,
    detail: true,
    notice:
      'Uma ficha por produto. A lista de insumos por peça (com perda) é mantida na página da ficha. O custo calculado e o preço sugerido são recalculados automaticamente e podem ser aplicados ao produto.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, unique: true, search: true, hint: 'Uma ficha técnica por produto.' },
      { name: 'mao_obra', label: 'Mão de obra (R$)', type: 'money', min: 0, default: 0 },
      { name: 'custos_indiretos', label: 'Custos indiretos (R$)', type: 'money', min: 0, default: 0 },
      { name: 'margem_pct', label: 'Margem (%)', type: 'percent', min: 0, max: 1000, default: 0, hint: 'Usada no preço sugerido: custo × (1 + margem/100).' },
      { name: 'custo_calculado', label: 'Custo calculado (R$)', type: 'money', readonly: true, hint: 'Σ insumos (com perda × custo médio) + mão de obra + indiretos.' },
      { name: 'preco_sugerido', label: 'Preço sugerido (R$)', type: 'money', readonly: true },
      { name: 'calculado_em', label: 'Calculado em', type: 'datetime', readonly: true, form: false },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Compras / Vendas
  // ----------------------------------------------------------------
  compras: {
    key: 'compras',
    empresa: true,
    table: 'compras',
    label: 'Compras',
    singular: 'Pedido de compra',
    labelFields: ['id'],
    ops: ALL_OPS,
    detail: true,
    notice:
      'Ao marcar o pedido como "Recebido", os insumos entram no estoque e o custo médio de cada insumo é atualizado automaticamente. Cancelar um pedido recebido estorna a entrada.',
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      { name: 'data', label: 'Data', type: 'date', required: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'pendente',
        options: [
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'aprovado', label: 'Aprovado', tone: 'blue' },
          { value: 'parcial', label: 'Recebido parcialmente', tone: 'blue' },
          { value: 'recebido', label: 'Recebido', tone: 'green' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
      },
      { name: 'aprovada_em', label: 'Aprovada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'aprovada_por', label: 'Aprovada por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'total', label: 'Total (R$)', type: 'money', readonly: true, hint: 'Calculado a partir dos itens (e do frete).' },
      { name: 'condicao_pagamento', label: 'Condição de pagamento', type: 'text', maxLength: 60, list: false, placeholder: 'À vista, 30/60 dias...' },
      { name: 'frete', label: 'Frete (R$)', type: 'money', min: 0, default: 0, list: false },
      { name: 'previsao_entrega', label: 'Previsão de entrega', type: 'date', list: false },
      { name: 'nota_fiscal', label: 'Nota fiscal', type: 'text', maxLength: 60, list: false, placeholder: 'Número da NF' },
      { name: 'local_entrada', label: 'Armazém de entrada', type: 'text', maxLength: 60, list: false, hint: 'Local físico onde a mercadoria foi recebida.' },
      { name: 'recebida_em', label: 'Recebida em', type: 'datetime', readonly: true, form: false },
      {
        name: 'fin_conta_id',
        label: 'Conta financeira (pagamento)',
        type: 'ref',
        ref: 'contas_financeiras',
        search: true,
        list: false,
        section: 'Financeiro',
      },
      {
        name: 'fin_status',
        label: 'Situação financeira',
        type: 'select',
        default: 'a_pagar',
        list: false,
        section: 'Financeiro',
        options: [
          { value: 'a_pagar', label: 'A pagar', tone: 'amber' },
          { value: 'pago', label: 'Pago', tone: 'green' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
      },
      {
        name: 'fin_forma_pagamento',
        label: 'Forma de pagamento',
        type: 'select',
        list: false,
        section: 'Financeiro',
        options: [
          { value: 'pix', label: 'Pix' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'dinheiro', label: 'Dinheiro' },
          { value: 'transferencia', label: 'Transferência' },
          { value: 'outros', label: 'Outros' },
        ],
      },
      { name: 'fin_vencimento', label: 'Vencimento / previsão', type: 'date', list: false, section: 'Financeiro' },
      { name: 'fin_parcelas', label: 'Parcelas', type: 'integer', min: 1, default: 1, list: false, section: 'Financeiro' },
      // JSONB: o recebimento grava a lista de duplicatas (suprimentos.ts) e o
      // financeiro lê a lista de volta (financeiro.ts). Campo sem formulário.
      { name: 'fin_parcelas_detalhes', label: 'Detalhes das parcelas', type: 'json', list: false, form: false },
      { name: 'fin_pago_em', label: 'Pago em', type: 'date', list: false, section: 'Financeiro' },
      { name: 'fin_documento', label: 'Comprovante / doc.', type: 'text', maxLength: 80, list: false, section: 'Financeiro', placeholder: 'Nº comprovante, código Pix...' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  vendas: {
    key: 'vendas',
    empresa: true,
    // A06-14: um representante só enxerga os próprios pedidos.
    escopo: 'representante_id',
    table: 'vendas',
    label: 'Vendas',
    singular: 'Pedido de venda',
    labelFields: ['id'],
    ops: ALL_OPS,
    detail: true,
    notice:
      'Ao "Faturar", as peças saem do estoque (local de saída, com fallback para o Local padrão) e a comissão do representante é congelada. Cancelar um pedido faturado/entregue estorna a saída.',
    fields: [
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, search: true },
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', search: true },
      { name: 'data', label: 'Data', type: 'date', required: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'aberta',
        options: [
          { value: 'cotacao', label: 'Cotação / Pedido do site', tone: 'blue' },
          { value: 'aberta', label: 'Aberta', tone: 'amber' },
          { value: 'faturada', label: 'Faturada', tone: 'green' },
          { value: 'entregue', label: 'Entregue', tone: 'blue' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
      },
      {
        name: 'canal_venda',
        label: 'Canal de venda',
        type: 'select',
        default: 'balcao',
        search: true,
        options: [
          { value: 'balcao', label: 'Balcão / Loja', tone: 'slate' },
          { value: 'pdv', label: 'PDV', tone: 'green' },
          { value: 'representante', label: 'Representante', tone: 'blue' },
          { value: 'whatsapp', label: 'WhatsApp / Indicação', tone: 'green' },
          { value: 'site_varejo', label: 'Site — Varejo', tone: 'amber' },
          { value: 'site_atacado', label: 'Site — Atacado', tone: 'red' },
          { value: 'marketplace', label: 'Marketplace', tone: 'red' },
          { value: 'outro', label: 'Outro', tone: 'slate' },
        ],
      },
      {
        name: 'fin_conta_id',
        label: 'Conta financeira (recebimento)',
        type: 'ref',
        ref: 'contas_financeiras',
        search: true,
        list: false,
        section: 'Financeiro',
      },
      {
        name: 'fin_status',
        label: 'Situação financeira',
        type: 'select',
        default: 'a_receber',
        list: false,
        section: 'Financeiro',
        options: [
          { value: 'a_receber', label: 'A receber', tone: 'amber' },
          { value: 'recebido', label: 'Recebido', tone: 'green' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
      },
      {
        name: 'fin_forma_pagamento',
        label: 'Forma de pagamento',
        type: 'select',
        list: false,
        section: 'Financeiro',
        options: [
          { value: 'pix', label: 'Pix' },
          { value: 'cartao_credito', label: 'Cartão de crédito' },
          { value: 'cartao_debito', label: 'Cartão de débito' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'dinheiro', label: 'Dinheiro' },
          { value: 'transferencia', label: 'Transferência' },
          { value: 'outros', label: 'Outros' },
        ],
      },
      { name: 'fin_vencimento', label: 'Vencimento / previsão', type: 'date', list: false, section: 'Financeiro' },
      { name: 'fin_parcelas', label: 'Parcelas', type: 'integer', min: 1, default: 1, list: false, section: 'Financeiro' },
      { name: 'fin_recebido_em', label: 'Recebido em', type: 'date', list: false, section: 'Financeiro' },
      { name: 'fin_documento', label: 'Comprovante / doc.', type: 'text', maxLength: 80, list: false, section: 'Financeiro', placeholder: 'Nº comprovante, código Pix...' },
      { name: 'total', label: 'Total (R$)', type: 'money', readonly: true, hint: 'Calculado a partir dos itens, desconto e frete — nunca é editável.' },
      { name: 'condicao_pagamento', label: 'Condição de pagamento', type: 'text', maxLength: 60, list: false, placeholder: 'À vista, 30/60 dias...' },
      { name: 'desconto', label: 'Desconto (R$)', type: 'money', min: 0, default: 0, list: false },
      { name: 'frete', label: 'Frete (R$)', type: 'money', min: 0, default: 0, list: false },
      { name: 'previsao_entrega', label: 'Previsão de entrega', type: 'date', list: false },
      { name: 'pedido_cliente', label: 'Pedido do cliente', type: 'text', maxLength: 60, list: false, placeholder: 'Número do pedido no cliente' },
      { name: 'local_saida', label: 'Local de saída', type: 'text', maxLength: 60, list: false, hint: 'Local de onde as peças saem no faturamento. Começa no Local padrão, mas você pode escolher outro. Se não houver saldo, tenta o Local padrão.' },
      // E4.2.1 (GAP-ESTQ-PDV-LOCAL-TEXTO): local canônico. Gravado pelo PDV e zerado
      // quando o texto local_saida é editado. Venda legada = NULL (usa o texto).
      { name: 'local_saida_id', label: 'Local de saída (ID)', type: 'ref', ref: 'locais', list: false, form: false, readonly: true },
      { name: 'comissao_pct', label: 'Comissão (%)', type: 'percent', readonly: true, form: false },
      { name: 'comissao_valor', label: 'Comissão (R$)', type: 'money', readonly: true, form: false },
      { name: 'faturada_em', label: 'Faturada em', type: 'datetime', readonly: true, form: false },
      // Estado fiscal: persistido apenas pelos endpoints de NF-e (o CRUD descarta
      // estes campos), então a UI nunca mostra "emitida" para o que é simulação.
      {
        name: 'nfe_status',
        label: 'NF-e',
        type: 'select',
        default: 'nao_emitida',
        list: true,
        form: false,
        readonly: true,
        options: [
          { value: 'nao_emitida', label: 'NF-e não emitida', tone: 'slate' },
          { value: 'simulada', label: 'NF-e simulada', tone: 'amber' },
          { value: 'emitida', label: 'NF-e emitida', tone: 'green' },
          { value: 'cancelada', label: 'NF-e cancelada', tone: 'red' },
        ],
      },
      { name: 'nfe_numero', label: 'Número da NF-e', type: 'text', list: false, form: false, readonly: true },
      { name: 'nfe_emitida_em', label: 'NF-e emitida em', type: 'datetime', list: false, form: false, readonly: true },
      { name: 'nfe_provider', label: 'Provedor da NF-e', type: 'text', maxLength: 20, list: false, form: false, readonly: true },
      // Preenchidos exclusivamente pela máquina de estados de fiscal.ts.
      { name: 'documento_fiscal_id', label: 'Documento fiscal', type: 'ref', ref: 'documentos_fiscais', list: false, form: false, readonly: true },
      { name: 'nfe_chave', label: 'Chave de acesso da NF-e', type: 'text', maxLength: 44, list: false, form: false, readonly: true },
      // ---- P1: amarração com proposta, PDV, expedição e logística ----
      // Preenchidos pelos endpoints próprios; o CRUD genérico não os escreve.
      {
        name: 'expedicao_etapa',
        label: 'Expedição',
        type: 'select',
        default: 'pendente',
        readonly: true,
        options: [
          { value: 'pendente', label: 'Aguardando', tone: 'slate' },
          { value: 'separacao', label: 'Em separação', tone: 'amber' },
          { value: 'conferida', label: 'Conferida', tone: 'blue' },
          { value: 'embalada', label: 'Embalada', tone: 'blue' },
          { value: 'expedida', label: 'Expedida', tone: 'green' },
        ],
      },
      { name: 'proposta_id', label: 'Proposta de origem', type: 'ref', ref: 'propostas', list: false, form: false, readonly: true },
      { name: 'pdv_caixa_id', label: 'Caixa do PDV', type: 'ref', ref: 'pdv_caixas', list: false, form: false, readonly: true },
      { name: 'envio_id', label: 'Envio', type: 'ref', ref: 'envios', list: false, form: false, readonly: true },
      // GOLIVE-03: rastro do pedido externo quando a venda nasce da ponte de
      // marketplace. Gravados SÓ pela ponte; a unicidade (empresa, canal,
      // pedido externo) é o índice `uq_vendas_pedido_externo`.
      { name: 'pedido_externo_canal', label: 'Canal do pedido externo', type: 'text', maxLength: 40, list: false, form: false, readonly: true },
      { name: 'pedido_externo_id', label: 'Pedido externo', type: 'text', maxLength: 120, list: false, form: false, readonly: true },
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 120, list: false, form: false, readonly: true },
      { name: 'pdv_valor_recebido', label: 'Valor recebido no PDV', type: 'money', list: false, form: false, readonly: true },
      { name: 'pdv_troco', label: 'Troco no PDV', type: 'money', list: false, form: false, readonly: true },
      { name: 'pdv_operador_id', label: 'Operador do PDV', type: 'ref', ref: 'usuarios', list: false, form: false, readonly: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  // Trilha imutável da máquina de estados do pedido de venda (migration 0109).
  // Cada mudança de `vendas.status` vira uma linha — quem, quando, de→para, por
  // qual canal e por quê. A AUTORIDADE do estado continua sendo `vendas.status`.
  vendas_status_historico: {
    key: 'vendas_status_historico',
    empresa: true,
    internal: true,
    table: 'vendas_status_historico',
    label: 'Histórico de estado do pedido',
    singular: 'Transição de estado',
    labelFields: ['status_novo'],
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Trilha imutável do ciclo do pedido: cada transição de estado com autor, canal e motivo.',
    fields: [
      { name: 'venda_id', label: 'Pedido', type: 'ref', ref: 'vendas', required: true, search: true },
      { name: 'status_anterior', label: 'De', type: 'text' },
      { name: 'status_novo', label: 'Para', type: 'text', required: true, search: true },
      {
        name: 'origem',
        label: 'Origem',
        type: 'select',
        default: 'erp',
        search: true,
        options: [
          { value: 'erp', label: 'ERP (tela)', tone: 'slate' },
          { value: 'expedicao', label: 'Expedição', tone: 'blue' },
          { value: 'fiscal', label: 'Fiscal (NF-e)', tone: 'blue' },
          { value: 'pdv', label: 'PDV', tone: 'green' },
          { value: 'portal', label: 'Portal do cliente', tone: 'amber' },
          { value: 'marketplace', label: 'Marketplace', tone: 'red' },
          { value: 'aprovacao', label: 'Aprovação', tone: 'amber' },
          { value: 'devolucao', label: 'Devolução', tone: 'red' },
          { value: 'sistema', label: 'Sistema', tone: 'slate' },
        ],
      },
      { name: 'motivo', label: 'Motivo', type: 'text', maxLength: 500, wide: true },
      { name: 'referencia_externa', label: 'Referência externa', type: 'text', maxLength: 120 },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'usuario_nome', label: 'Autor', type: 'text' },
      { name: 'criado_em', label: 'Quando', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['venda_id', 'status_novo', 'origem'],
  },

  // ----------------------------------------------------------------
  // Interno — itens de pedidos e estoque de insumos.
  // Manipulados por pedidos.ts (sub-recursos), não pela API genérica.
  // ----------------------------------------------------------------
  itens_venda: {
    key: 'itens_venda',
    empresa: true,
    table: 'itens_venda',
    label: 'Itens de venda',
    singular: 'Item de venda',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'integer' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos', required: true },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, min: 1 },
      { name: 'preco_unitario', label: 'Preço unitário', type: 'money', required: true, min: 0 },
      { name: 'desconto_pct', label: 'Desconto (%)', type: 'percent', min: 0, max: 100, default: 0 },
      { name: 'subtotal', label: 'Subtotal', type: 'money', readonly: true },
      // P1: o preço usado fica CONGELADO — mudar a lista de preço depois não
      // reescreve a venda. É isso que torna a venda auditável no tempo.
      { name: 'lista_preco_id', label: 'Lista de preço', type: 'ref', ref: 'listas_preco', list: false, readonly: true },
      { name: 'preco_tabela', label: 'Preço de tabela', type: 'money', list: false, readonly: true },
      // EVIDÊNCIA de importação Woo: o preço recebido da loja. NUNCA é o preço da
      // venda (a autoridade é o ERP); fica preservado para conferência (A06-01).
      { name: 'preco_externo_recebido', label: 'Preço externo recebido', type: 'money', list: false, readonly: true },
    ],
  },

  // ----------------------------------------------------------------
  // GOLIVE-03 — registro ANALÍTICO multicanal (`sales`/`sale_items`).
  //
  // Interno de propósito: NÃO é recurso de API nem do menu. Existe para que a
  // ponte marketplace → venda operacional (server/src/marketplaceOperacional.ts)
  // leia a ordem ingerida e grave nela o vínculo com a venda operacional. O BI
  // (`negocios.ts`) continua lendo `sales` por SQL direto.
  // ----------------------------------------------------------------
  sales: {
    key: 'sales',
    empresa: true,
    table: 'sales',
    label: 'Vendas multicanal (analítico)',
    singular: 'Venda multicanal',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'id', label: 'ID', type: 'text', readonly: true },
      { name: 'reference', label: 'Referência', type: 'text' },
      { name: 'quantity', label: 'Quantidade', type: 'integer' },
      { name: 'amount_cents', label: 'Valor (centavos)', type: 'integer' },
      { name: 'currency', label: 'Moeda', type: 'text' },
      { name: 'status', label: 'Status', type: 'text', search: true },
      { name: 'occurred_at', label: 'Ocorrida em', type: 'datetime' },
      { name: 'channel', label: 'Canal', type: 'text', search: true },
      { name: 'external_order_id', label: 'Pedido externo', type: 'text', search: true },
      { name: 'usuario_id', label: 'Usuário', type: 'integer' },
      { name: 'buyer_name', label: 'Comprador', type: 'text', search: true },
      { name: 'buyer_email', label: 'E-mail do comprador', type: 'text', search: true },
      { name: 'operational_venda_id', label: 'Venda operacional', type: 'integer' },
    ],
  },

  sale_items: {
    key: 'sale_items',
    empresa: false,
    table: 'sale_items',
    label: 'Itens de venda multicanal',
    singular: 'Item de venda multicanal',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'id', label: 'ID', type: 'text', readonly: true },
      { name: 'sale_id', label: 'Venda', type: 'text' },
      { name: 'product_id', label: 'Produto', type: 'integer' },
      { name: 'size_id', label: 'Tamanho', type: 'integer' },
      { name: 'variacao_externa', label: 'Variação externa', type: 'text' },
      { name: 'quantity', label: 'Quantidade', type: 'integer' },
      { name: 'unit_price_cents', label: 'Preço unitário (centavos)', type: 'integer' },
      { name: 'discount_cents', label: 'Desconto (centavos)', type: 'integer' },
      { name: 'subtotal_cents', label: 'Subtotal (centavos)', type: 'integer' },
    ],
  },

  itens_compra: {
    key: 'itens_compra',
    empresa: true,
    table: 'itens_compra',
    label: 'Itens de compra',
    singular: 'Item de compra',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'compra_id', label: 'Compra', type: 'integer' },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'codigo_fornecedor', label: 'Código do fornecedor', type: 'text', list: false },
      { name: 'quantidade', label: 'Quantidade', type: 'number', required: true, min: 0.001 },
      // P1: recebimento parcial. Atualizada por UPDATE condicional no
      // recebimento — nunca por edição direta, para não exceder o pedido.
      { name: 'quantidade_recebida', label: 'Recebida', type: 'number', default: 0, readonly: true, hint: 'Soma dos recebimentos parciais. Nunca excede a quantidade pedida.' },
      { name: 'preco_unitario', label: 'Preço unitário', type: 'money', required: true, min: 0 },
      { name: 'unidade', label: 'Unidade', type: 'text', list: false },
      { name: 'quantidade_original', label: 'Quantidade original (cotação)', type: 'number', readonly: true, form: false },
      { name: 'unidade_original', label: 'Unidade original (cotação)', type: 'text', readonly: true, form: false },
      { name: 'unidade_conversao_origem', label: 'Origem da conversão', type: 'text', readonly: true, form: false },
      { name: 'unidade_conversao_fator', label: 'Fator aplicado', type: 'number', readonly: true, form: false },
      { name: 'unidade_conversao_status', label: 'Status da conversão', type: 'text', readonly: true, form: false },
      { name: 'unidade_conversao_snapshot', label: 'Snapshot da conversão', type: 'json', readonly: true, form: false, list: false },
      { name: 'unidade_conversao_em', label: 'Conversão calculada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'ncm', label: 'NCM', type: 'text', list: false },
      { name: 'cfop', label: 'CFOP', type: 'text', list: false },
      // JSONB: impostos da linha lidos da NF-e (importacao), sem formulário.
      { name: 'dados_fiscais', label: 'Dados fiscais', type: 'json', list: false },
      // E3.1 (GAP-COMP-CUSTOS): parcela do frete da compra e imposto que compõe
      // custo atribuídos a esta linha. Gravados pela regra canônica de
      // recebimento (custoRecebimento.ts), não à mão — editar aqui desalinha o
      // custo efetivo que ficou na movimentação.
      { name: 'custo_frete_rateado', label: 'Frete rateado', type: 'money', min: 0, default: 0, readonly: true, form: false, list: false, hint: 'Parte do frete da compra atribuída a esta linha, proporcional ao valor. Preenchido no recebimento.' },
      { name: 'custo_impostos', label: 'Impostos no custo', type: 'money', min: 0, default: 0, readonly: true, form: false, list: false, hint: 'Somente imposto NÃO recuperável informado. O ERP não calcula imposto de compra por conta própria.' },
      { name: 'local', label: 'Local de entrada', type: 'text', list: false },
    ],
  },

  produto_fornecedor_skus: {
    key: 'produto_fornecedor_skus',
    empresa: true,
    table: 'produto_fornecedor_skus',
    label: 'De-para de produtos do fornecedor',
    singular: 'De-para de produto',
    labelFields: ['codigo_fornecedor', 'descricao'],
    // E3.2: deixou de ser interno. O de-para é cadastro que o comprador mantém
    // todo dia — antes só o importador de XML o usava, sem tela. Continua sendo
    // ASSOCIAÇÃO: não cria produto, só aponta para um já existente.
    //
    // Sem `delete` de propósito: apagar destruiria o rastro das importações que
    // usaram o de-para. O caminho é `ativo: false`.
    ops: { create: true, update: true, delete: false },
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true },
      { name: 'codigo_fornecedor', label: 'Código do fornecedor', type: 'text', required: true, hint: 'O cProd que vem na NF-e deste fornecedor. Único por fornecedor.' },
      { name: 'descricao', label: 'Descrição do fornecedor', type: 'text', hint: 'Como o fornecedor descreve o item. Serve para conferir o de-para sem abrir a nota.' },
      { name: 'produto_id', label: 'Produto interno', type: 'ref', ref: 'produtos', required: true, hint: 'O SKU do ERP que este código representa.' },
      { name: 'tamanho_id', label: 'Variação', type: 'ref', ref: 'tamanhos', hint: 'Deixe vazio se o produto não tem variação.' },
      { name: 'unidade', label: 'Unidade do fornecedor', type: 'text', hint: 'UN, CX, PC, KG, M… A quantidade da NF só faz sentido diante dela.' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true, hint: 'Inative um de-para obsoleto em vez de apagar: o histórico das importações que o usaram fica preservado.' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', list: false },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', list: false },
    ],
  },

  importacoes_nfe: {
    key: 'importacoes_nfe',
    empresa: true,
    table: 'importacoes_nfe',
    label: 'Importações de NF-e',
    singular: 'Importação de NF-e',
    labelFields: ['numero'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'chave_acesso', label: 'Chave de acesso', type: 'text', unique: true },
      { name: 'xml_hash', label: 'Hash do XML', type: 'text' },
      { name: 'compra_id', label: 'Compra', type: 'ref', ref: 'compras' },
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores' },
      { name: 'numero', label: 'Número', type: 'text' },
      { name: 'serie', label: 'Série', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'dados_fiscais', label: 'Dados fiscais', type: 'json', list: false },
      { name: 'importado_em', label: 'Importado em', type: 'datetime', list: false },
    ],
  },

  // ----------------------------------------------------------------
  // Fase 3 — itens de OP por grade e insumos da ficha técnica
  // (internos; manipulados por sub-recursos em producao.ts)
  // ----------------------------------------------------------------
  itens_ordem: {
    key: 'itens_ordem',
    empresa: true,
    table: 'itens_ordem',
    label: 'Itens da OP (grade)',
    singular: 'Item da OP',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'ordem_id', label: 'OP', type: 'integer' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos', required: true },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, min: 0 },
      { name: 'produzido', label: 'Produzido', type: 'integer', min: 0, default: 0, readonly: true, hint: 'Atualizado pelos apontamentos e ao concluir a OP.' },
      { name: 'perdido', label: 'Perdido', type: 'integer', min: 0, default: 0, readonly: true, list: false, hint: 'Peças refugadas neste tamanho.' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false },
    ],
    orderBy: { field: 'tamanho_id', dir: 'asc' },
  },

  // E2 — trilha de transições da OP. Append-only: a linha nasce e nunca é
  // editada, exatamente como expedicao_eventos / proposta_eventos.
  ordens_eventos: {
    key: 'ordens_eventos',
    empresa: true,
    internal: true,
    table: 'ordens_eventos',
    label: 'Eventos da OP',
    singular: 'Evento da OP',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'ordem_id', label: 'OP', type: 'ref', ref: 'ordens' },
      {
        name: 'evento',
        label: 'Evento',
        type: 'select',
        options: [
          { value: 'criada', label: 'Criada', tone: 'slate' },
          { value: 'liberada', label: 'Liberada', tone: 'amber' },
          { value: 'iniciada', label: 'Iniciada', tone: 'blue' },
          { value: 'apontamento', label: 'Apontamento', tone: 'blue' },
          { value: 'perda', label: 'Perda', tone: 'red' },
          { value: 'consumo', label: 'Consumo de insumo', tone: 'amber' },
          { value: 'parcial', label: 'Parcial', tone: 'blue' },
          { value: 'concluida', label: 'Concluída', tone: 'green' },
          { value: 'reaberta', label: 'Reaberta', tone: 'amber' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
          { value: 'atalho', label: 'Atalho de fluxo', tone: 'amber' },
          { value: 'edicao', label: 'Edição', tone: 'slate' },
        ],
      },
      { name: 'de_status', label: 'De', type: 'text', list: false },
      { name: 'para_status', label: 'Para', type: 'text', list: false },
      { name: 'mensagem', label: 'Mensagem', type: 'text' },
      { name: 'dados', label: 'Dados do evento', type: 'json', readonly: true, form: false, list: false },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    // id, não criado_em: eventos do mesmo instante (apontamento + perda) precisam
    // de ordem estável, e o id é monotônico numa trilha append-only.
    orderBy: { field: 'id', dir: 'asc' },
  },

  // E2 — apontamento de produção. Também append-only e criado APENAS pelo
  // endpoint de fluxo (POST /api/ordens/:id/apontamentos): é ele que consome
  // insumo e acumula produzido/perdido, então um INSERT direto descolaria a OP
  // do estoque.
  ordens_apontamentos: {
    key: 'ordens_apontamentos',
    empresa: true,
    internal: true,
    table: 'ordens_apontamentos',
    label: 'Apontamentos de produção',
    singular: 'Apontamento',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'ordem_id', label: 'OP', type: 'ref', ref: 'ordens' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'quantidade_produzida', label: 'Produzido', type: 'integer', min: 0 },
      { name: 'quantidade_perdida', label: 'Perdido', type: 'integer', min: 0 },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500 },
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 120, readonly: true, form: false, list: false },
      { name: 'usuario_id', label: 'Apontado por', type: 'ref', ref: 'usuarios' },
      // `apontado_em` (não `criado_em`): é o carimbo que a operação usa.
      { name: 'apontado_em', label: 'Apontado em', type: 'datetime', readonly: true, list: false },
    ],
    orderBy: { field: 'apontado_em', dir: 'asc' },
  },

  itens_ficha_tecnica: {
    key: 'itens_ficha_tecnica',
    empresa: true,
    table: 'itens_ficha_tecnica',
    label: 'Insumos da ficha técnica',
    singular: 'Insumo da ficha',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'ficha_id', label: 'Ficha', type: 'integer' },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', required: true },
      { name: 'consumo', label: 'Consumo por peça', type: 'number', required: true, min: 0.001, hint: 'Ex.: 1.5 m de tecido por peça.' },
      { name: 'perda_pct', label: 'Perda (%)', type: 'percent', min: 0, max: 100, default: 0, hint: 'Acrescenta perda no custo: consumo × (1 + perda/100).' },
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },

  // ----------------------------------------------------------------
  // Fase 3 — Estoque de insumos (módulo público)
  // ----------------------------------------------------------------
  estoque_insumos: {
    key: 'estoque_insumos',
    empresa: true,
    table: 'estoque_insumos',
    label: 'Estoque de Insumos',
    singular: 'Saldo de insumo',
    labelFields: ['insumo_id'],
    ops: { create: false, update: true, delete: false },
    notice: 'Saldo de matéria-prima. Entradas automáticas: compras recebidas e OPs concluídas consomem. Use "Movimentações de insumos" para lançamentos manuais e edite aqui apenas o estoque mínimo.',
    fields: [
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', required: true, search: true, readonly: true },
      { name: 'quantidade', label: 'Saldo', type: 'number', readonly: true, hint: 'Alterado apenas por movimentações (compra, ajuste, consumo de OP).' },
      { name: 'estoque_min', label: 'Estoque mínimo', type: 'number', min: 0, default: 0, hint: 'Abaixo disso o insumo entra em alerta no Dashboard.' },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true, list: false },
    ],
    orderBy: { field: 'insumo_id', dir: 'asc' },
  },

  movimentacoes_insumos: {
    key: 'movimentacoes_insumos',
    empresa: true,
    table: 'movimentacoes_insumos',
    label: 'Movimentações de Insumos',
    singular: 'Movimentação de insumo',
    labelFields: ['id'],
    ops: { create: true, update: false, delete: false },
    notice: 'Lançamentos manuais de insumos (entrada por compra é automática). Toda movimentação atualiza o saldo e é imutável.',
    fields: [
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        options: [
          { value: 'entrada', label: 'Entrada', tone: 'green' },
          { value: 'saida', label: 'Saída', tone: 'red' },
          { value: 'ajuste', label: 'Ajuste', tone: 'amber' },
        ],
      },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', required: true },
      { name: 'quantidade', label: 'Quantidade', type: 'number', required: true, hint: 'Entrada/saída: positivo. Ajuste: negativo para reduzir o saldo.' },
      // E3.1: NÃO é mais "apenas histórico" — é o valor usado para desfazer o
      // custo médio no estorno. Editá-lo manualmente desalinha a contabilidade.
      { name: 'custo_unitario', label: 'Custo unitário', type: 'money', min: 0, default: 0, hint: 'Custo efetivo da entrada (preço + frete rateado + imposto que compõe custo). É a base do estorno do custo médio.' },
      // E3.1: vínculo estrutural. Antes o estorno localizava a entrada pelo TEXTO
      // do motivo, e o recebimento parcial (que grava "Recebimento parcial —
      // Compra #N") nunca era encontrado — a entrada ficava sem estorno.
      { name: 'compra_id', label: 'Compra', type: 'ref', ref: 'compras', list: false, search: true },
      { name: 'recebimento_id', label: 'Recebimento', type: 'ref', ref: 'compra_recebimentos', list: false },
      { name: 'item_compra_id', label: 'Item da compra', type: 'ref', ref: 'itens_compra', list: false },
      { name: 'motivo', label: 'Motivo', type: 'text', search: true, maxLength: 200, wide: true },
      // E2: vínculo FORMAL com a OP que consumiu o insumo (antes só o texto do
      // motivo ligava as duas coisas, e o estorno dependia de dar match nele).
      { name: 'ordem_id', label: 'Ordem de fabricação', type: 'ref', ref: 'ordens', search: true, hint: 'Preenchido automaticamente no consumo por OP.' },
      { name: 'devolucao_fornecedor_id', label: 'Devolução ao fornecedor', type: 'integer', readonly: true, list: false, form: false },
      { name: 'lote_id', label: 'Lote', type: 'ref', ref: 'lotes', search: true, hint: 'Lote físico do insumo (opcional).' },
      { name: 'data', label: 'Data', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Fase 4 — Inventário
  // ----------------------------------------------------------------
  // --------------------------------------------------------------------------
  // ESTOQUE 3.0 — TRANSFERÊNCIA FORMAL E RESERVA (migration 0052)
  //
  // Estas tabelas são SOMENTE LEITURA no CRUD genérico de propósito: quem
  // escreve é o documento (endpoints de estado em server/src/estoqueTransferencia.ts),
  // para que nenhuma tela consiga "pular" a máquina de estados ou mexer no
  // saldo por fora das movimentações oficiais.
  // --------------------------------------------------------------------------
  estoque_transferencias: {
    key: 'estoque_transferencias',
    table: 'estoque_transferencias',
    label: 'Transferências entre locais',
    singular: 'Transferência',
    labelFields: ['id'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice:
      'Documento de transferência: SOLICITADA → APROVADA → EM_TRANSITO → RECEBIDA (ou CANCELADA antes da expedição). O saldo só muda na expedição (saída na origem) e no recebimento (entrada no destino).',
    fields: [
      { name: 'origem_local_id', label: 'Origem', type: 'ref', ref: 'locais', required: true, search: true },
      { name: 'destino_local_id', label: 'Destino', type: 'ref', ref: 'locais', required: true, search: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        search: true,
        options: [
          { value: 'solicitada', label: 'Solicitada', tone: 'amber' },
          { value: 'aprovada', label: 'Aprovada', tone: 'blue' },
          { value: 'em_transito', label: 'Em trânsito', tone: 'blue' },
          { value: 'recebida', label: 'Recebida', tone: 'green' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
      },
      { name: 'solicitante_id', label: 'Solicitante', type: 'ref', ref: 'usuarios', search: true },
      { name: 'aprovador_id', label: 'Aprovador', type: 'ref', ref: 'usuarios', list: false },
      { name: 'solicitada_em', label: 'Solicitada em', type: 'datetime', readonly: true },
      { name: 'aprovada_em', label: 'Aprovada em', type: 'datetime', readonly: true, list: false },
      { name: 'expedida_em', label: 'Expedida em', type: 'datetime', readonly: true, list: false },
      { name: 'recebida_em', label: 'Recebida em', type: 'datetime', readonly: true, list: false },
      { name: 'cancelada_em', label: 'Cancelada em', type: 'datetime', readonly: true, list: false },
      { name: 'motivo_cancelamento', label: 'Motivo do cancelamento', type: 'text', readonly: true, list: false, wide: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', readonly: true, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['status', 'origem_local_id', 'destino_local_id'],
    uso: { recurso: 'estoque_transferencia_itens', campo: 'transferencia_id', singular: 'item', plural: 'itens' },
  },
  estoque_transferencia_itens: {
    key: 'estoque_transferencia_itens',
    table: 'estoque_transferencia_itens',
    label: 'Itens da transferência',
    singular: 'Item',
    labelFields: ['produto_id'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Itens pertencem ao documento de transferência e são gravados com ele.',
    fields: [
      { name: 'transferencia_id', label: 'Transferência', type: 'ref', ref: 'estoque_transferencias', required: true, search: true },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, min: 1 },
      { name: 'quantidade_recebida', label: 'Recebida', type: 'integer', min: 0 },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false },
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },
  estoque_transferencia_eventos: {
    key: 'estoque_transferencia_eventos',
    table: 'estoque_transferencia_eventos',
    label: 'Eventos da transferência',
    singular: 'Evento',
    labelFields: ['status_novo'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Trilha da transferência: cada mudança de estado com usuário, data e observação.',
    fields: [
      { name: 'transferencia_id', label: 'Transferência', type: 'ref', ref: 'estoque_transferencias', required: true, search: true },
      { name: 'status_anterior', label: 'De', type: 'text' },
      { name: 'status_novo', label: 'Para', type: 'text', required: true, search: true },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'observacao', label: 'Observação', type: 'text', maxLength: 300, wide: true },
      { name: 'criado_em', label: 'Quando', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['transferencia_id', 'status_novo'],
  },
  estoque_reservas: {
    key: 'estoque_reservas',
    table: 'estoque_reservas',
    label: 'Reservas de estoque',
    singular: 'Reserva',
    labelFields: ['motivo'],
    empresa: true,
    // A reserva é criada pelo endpoint /api/estoque/reservas, que VALIDA o
    // disponível (físico − comprometido). O CRUD genérico não pode abrir um
    // caminho paralelo que reserve acima do estoque.
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice:
      'Quantidade comprometida (reserva, empenho ou bloqueio). Liberar devolve ao disponível — reserva NUNCA movimenta estoque. disponível = físico − reservado − bloqueado − empenhado.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'local_id', label: 'Local', type: 'ref', ref: 'locais' },
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, default: 'reserva', options: [
        { value: 'reserva', label: 'Reserva', tone: 'blue' },
        { value: 'empenho', label: 'Empenho', tone: 'amber' },
        { value: 'bloqueio', label: 'Bloqueio', tone: 'red' },
      ] },
      { name: 'quantidade', label: 'Quantidade', type: 'integer', required: true, min: 1 },
      { name: 'status', label: 'Status', type: 'select', search: true, default: 'ativa', options: [
        { value: 'ativa', label: 'Ativa', tone: 'amber' },
        { value: 'liberada', label: 'Liberada', tone: 'slate' },
        { value: 'consumida', label: 'Consumida', tone: 'green' },
        { value: 'expirada', label: 'Expirada', tone: 'slate' },
      ] },
      { name: 'origem_recurso', label: 'Documento de origem', type: 'text', maxLength: 60, hint: 'Recurso que comprometeu a quantidade (vendas, ordens, transferências...).' },
      { name: 'origem_id', label: 'Documento (id)', type: 'integer', min: 1 },
      { name: 'motivo', label: 'Motivo', type: 'text', maxLength: 300, wide: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios' },
      { name: 'expira_em', label: 'Expira em', type: 'date' },
      { name: 'liberada_em', label: 'Liberada em', type: 'datetime' },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['produto_id', 'local_id', 'tipo', 'status'],
    quickFilters: [
      { field: 'status', label: 'Status', options: [
        { value: '', label: 'Todas' },
        { value: 'ativa', label: 'Ativas' },
        { value: 'liberada', label: 'Liberadas' },
      ] },
    ],
  },
  inventarios: {
    key: 'inventarios',
    empresa: true,
    table: 'inventarios',
    label: 'Inventários',
    singular: 'Inventário',
    labelFields: ['id'],
    ops: { create: true, update: true, delete: false },
    notice: 'Abrir um inventário congela o saldo do local. A contagem é lançada item a item e o fechamento gera os ajustes automaticamente (somente gerente/admin).',
    fields: [
      { name: 'local', label: 'Local', type: 'text', list: false, maxLength: 60, hint: 'Preenchido automaticamente pelo seletor de local.' },
      { name: 'local_id', label: 'Local', type: 'ref', ref: 'locais', required: true, search: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        readonly: true,
        options: [
          { value: 'aberto', label: 'Aberto', tone: 'amber' },
          { value: 'fechado', label: 'Fechado', tone: 'green' },
        ],
      },
      { name: 'aberto_por', label: 'Aberto por', type: 'text', readonly: true },
      { name: 'aberto_em', label: 'Aberto em', type: 'datetime', readonly: true },
      { name: 'fechado_por', label: 'Fechado por', type: 'text', readonly: true, list: false },
      { name: 'fechado_em', label: 'Fechado em', type: 'datetime', readonly: true, list: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      { name: 'modalidade', label: 'Modalidade', type: 'text', readonly: true },
      { name: 'contagem_status', label: 'Status da contagem cíclica', type: 'text', readonly: true },
      { name: 'idempotency_key', label: 'Chave idempotente', type: 'text', readonly: true, list: false },
      { name: 'classificacao_abc', label: 'Classe ABC', type: 'text', readonly: true },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', readonly: true },
      { name: 'data_planejada', label: 'Data planejada', type: 'date', readonly: true },
      { name: 'responsavel_id', label: 'Responsável pela contagem', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'abc_periodo_inicio', label: 'Início do período ABC', type: 'date', readonly: true, list: false },
      { name: 'abc_periodo_fim', label: 'Fim do período ABC', type: 'date', readonly: true, list: false },
      { name: 'abc_criterio', label: 'Critério ABC', type: 'text', readonly: true, list: false },
      { name: 'abc_faixas', label: 'Faixas ABC', type: 'json', readonly: true, form: false, list: false },
      { name: 'abc_calculado_em', label: 'Classificado em', type: 'datetime', readonly: true, list: false },
      { name: 'abc_resultado', label: 'Resultado ABC', type: 'json', readonly: true, form: false, list: false },
      { name: 'conferido_por', label: 'Conferido por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'conferido_em', label: 'Conferido em', type: 'datetime', readonly: true, list: false },
      { name: 'aprovado_por', label: 'Aprovado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'aprovado_em', label: 'Aprovado em', type: 'datetime', readonly: true, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  itens_inventario: {
    key: 'itens_inventario',
    empresa: true,
    table: 'itens_inventario',
    label: 'Itens do inventário',
    singular: 'Item do inventário',
    labelFields: ['id'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'inventario_id', label: 'Inventário', type: 'integer' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'saldo_sistema', label: 'Saldo no sistema', type: 'integer', readonly: true },
      { name: 'contado', label: 'Contado', type: 'integer', min: 0 },
      { name: 'diferenca', label: 'Diferença', type: 'integer', readonly: true },
      { name: 'unidade', label: 'Unidade', type: 'text', readonly: true },
      { name: 'contado_por', label: 'Contado por', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'contado_em', label: 'Contado em', type: 'datetime', readonly: true },
      { name: 'motivo_divergencia', label: 'Motivo da divergência', type: 'textarea', readonly: true },
      { name: 'classificacao_abc', label: 'Classe ABC', type: 'text', readonly: true },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', readonly: true },
      { name: 'movimentacao_id', label: 'Movimentação de ajuste', type: 'ref', ref: 'movimentacoes', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'asc' },
  },

  // ----------------------------------------------------------------
  // Fase 3A — Políticas comerciais configuráveis por vigência e contexto
  // ----------------------------------------------------------------
  politicas_comerciais: {
    key: 'politicas_comerciais', table: 'politicas_comerciais', label: 'Políticas comerciais', singular: 'Política comercial',
    empresa: true,
    labelFields: ['nome'], ops: ALL_OPS, minPerfil: 'gerente',
    notice: 'Regras sazonais de preço e pedido. A regra mais específica prevalece: cliente → catálogo → coleção → canal → geral.',
    fields: [
      { name: 'nome', label: 'Nome da política', type: 'text', required: true, search: true, maxLength: 120, wide: true, placeholder: 'Pré-venda Inverno 2027' },
      { name: 'escopo', label: 'Aplicar por', type: 'select', required: true, default: 'geral', options: [
        { value: 'geral', label: 'Regra geral' }, { value: 'canal', label: 'Canal' }, { value: 'colecao', label: 'Coleção' }, { value: 'catalogo', label: 'Catálogo' }, { value: 'cliente', label: 'Cliente específico' }
      ] },
      { name: 'canal', label: 'Canal', type: 'select', options: [{ value: 'todos', label: 'Todos' }, { value: 'varejo', label: 'Varejo' }, { value: 'atacado', label: 'Atacado' }] },
      { name: 'colecao_id', label: 'Coleção', type: 'ref', ref: 'colecoes' },
      { name: 'catalogo_id', label: 'Catálogo', type: 'ref', ref: 'catalogos' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes' },
      { name: 'inicio_em', label: 'Início da vigência', type: 'date' },
      { name: 'fim_em', label: 'Fim da vigência', type: 'date' },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, hint: 'Desempata regras do mesmo escopo. Maior número vence.' },
      { name: 'desconto_pct', label: 'Desconto (%)', type: 'percent', default: 0, min: 0, max: 100 },
      { name: 'pedido_min_valor', label: 'Pedido mínimo (R$)', type: 'money', default: 0, min: 0 },
      { name: 'pedido_min_pecas', label: 'Pedido mínimo (peças)', type: 'integer', default: 0, min: 0 },
      { name: 'produto_min_qtd', label: 'Mínimo por produto', type: 'integer', default: 0, min: 0 },
      { name: 'multiplo_qtd', label: 'Múltiplo por item', type: 'integer', default: 1, min: 1 },
      { name: 'reserva_horas', label: 'Reserva após aprovação (horas)', type: 'integer', default: 0, min: 0 },
      { name: 'autoriza_cumulativo', label: 'Autoriza desconto cumulativo', type: 'boolean', default: false, hint: 'Quando ligado, o desconto desta política PODE incidir sobre um preço oficial por condição. Desligado (padrão), o preço da condição é FINAL.' },
      ativo, ...auditFields,
    ], orderBy: { field: 'prioridade', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // Fase 7 — Catálogos públicos
  // ----------------------------------------------------------------
  catalogos: {
    key: 'catalogos',
    empresa: true,
    table: 'catalogos',
    label: 'Catálogos públicos',
    singular: 'Catálogo',
    labelFields: ['nome'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Um link público (somente leitura) com os produtos, fotos e preços — para enviar a clientes e representantes pelo WhatsApp.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Catálogo Verão 2026 — Representantes' },
      { name: 'token', label: 'Token do link', type: 'text', readonly: true, hint: 'Gerado automaticamente. O link público é /catalogo/<token>.' },
      { name: 'senha', label: 'Senha de acesso (opcional)', type: 'password', virtual: true, list: false, min: 8, hint: 'Se preenchida, quem abrir o link precisará digitar esta senha.' },
      { name: 'colecao_id', label: 'Coleção (filtro)', type: 'ref', ref: 'colecoes', search: true, hint: 'Deixe vazio para todas as coleções.' },
      { name: 'categoria_id', label: 'Categoria (filtro)', type: 'ref', ref: 'categorias', search: true, hint: 'Deixe vazio para todas as categorias.' },
      {
        name: 'canal',
        label: 'Canal do catálogo',
        type: 'select',
        default: 'todos',
        options: [
          { value: 'todos', label: 'Todos (varejo + atacado)', tone: 'blue' },
          { value: 'varejo', label: 'Somente varejo', tone: 'green' },
          { value: 'atacado', label: 'Somente atacado', tone: 'red' },
        ],
      },
      {
        name: 'tabela_preco',
        label: 'Preços exibidos',
        type: 'select',
        default: 'automatico',
        options: [
          { value: 'automatico', label: 'Automático (segue o canal)' },
          { value: 'varejo', label: 'Somente preço de varejo' },
          { value: 'atacado', label: 'Somente preço de atacado' },
          { value: 'ambos', label: 'Varejo e atacado' },
        ],
      },
      { name: 'aceita_pedido_site', label: 'Aceitar pedidos pelo catálogo', type: 'boolean', default: true, hint: 'Permite que o cliente monte o pedido no link público e envie como cotação.' },
      { name: 'como_comprar', label: 'Como comprar / instruções', type: 'textarea', maxLength: 2000, list: false, wide: true, placeholder: 'Ex.: fale com seu representante pelo WhatsApp (11) ... — pedido mínimo 12 peças.' },
      { name: 'mostrar_preco', label: 'Mostrar preço', type: 'boolean', default: true, hint: 'Exibe o preço de venda no catálogo.' },
      { name: 'mostrar_saldo', label: 'Mostrar saldo por tamanho', type: 'boolean', default: false, hint: 'Exibe quantas peças há de cada tamanho (estoque físico).' },
      { name: 'mostrar_medidas', label: 'Mostrar tabela de medidas', type: 'boolean', default: true, hint: 'Exibe, em cada produto, a tabela de medidas da grade (largura, comprimento, manga...) com unidade, instruções de medição e data de atualização. Catálogos novos nascem com esse item ligado.' },
      { name: 'expira_em', label: 'Expira em', type: 'date', hint: 'Opcional: o link deixa de funcionar após esta data.' },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  // ----------------------------------------------------------------
  // FINANÇAS — módulo financeiro ligado a vendas, compras, custos e aportes
  // ----------------------------------------------------------------
  categorias_financeiras: {
    key: 'categorias_financeiras',
    empresa: true,
    minPerfil: 'gerente',
    table: 'categorias_financeiras',
    label: 'Categorias Financeiras',
    singular: 'Categoria financeira',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice: 'Classificação dos lançamentos: vendas, compras, folha, aluguel, energia, marketing, aporte de investidor etc.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, unique: true, search: true, maxLength: 80 },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'despesa',
        options: [
          { value: 'receita', label: 'Receita', tone: 'green' },
          { value: 'despesa', label: 'Despesa', tone: 'red' },
          { value: 'investimento', label: 'Investimento / aporte', tone: 'amber' },
        ],
      },
      {
        name: 'classificacao_dre',
        label: 'Classe na DRE',
        type: 'select',
        default: 'despesas_operacionais',
        section: 'Financeiro',
        options: [
          { value: 'receita', label: 'Receita', tone: 'green' },
          { value: 'cmv', label: 'Custo de mercadoria / insumos', tone: 'amber' },
          { value: 'mao_obra', label: 'Mão de obra / produção', tone: 'amber' },
          { value: 'despesas_operacionais', label: 'Despesas operacionais', tone: 'red' },
          { value: 'despesas_financeiras', label: 'Despesas financeiras / juros', tone: 'red' },
          { value: 'receitas_financeiras', label: 'Receitas financeiras / juros e multa', tone: 'green' },
          { value: 'impostos', label: 'Impostos e taxas', tone: 'red' },
          { value: 'investimento', label: 'Investimento / aporte', tone: 'blue' },
        ],
      },
      { name: 'pai_id', label: 'Categoria-pai', type: 'ref', ref: 'categorias_financeiras', search: true, list: false, hint: 'Plano de contas em dois níveis: ex. "Marketing" (pai) → "Tráfego pago" (filha). Deixe vazio para categoria principal.' },
      { name: 'cor', label: 'Cor', type: 'color', maxLength: 7, list: false },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    mock: [
      { id: 1, nome: 'Vendas pelo site', tipo: 'receita', classificacao_dre: 'receita', ativo: true },
      { id: 2, nome: 'Vendas em balcão', tipo: 'receita', classificacao_dre: 'receita', ativo: true },
      { id: 3, nome: 'Compras de insumos', tipo: 'despesa', classificacao_dre: 'cmv', ativo: true },
      { id: 4, nome: 'Mão de obra / produção', tipo: 'despesa', classificacao_dre: 'mao_obra', ativo: true },
      { id: 5, nome: 'Logística e frete', tipo: 'despesa', classificacao_dre: 'despesas_operacionais', ativo: true },
      { id: 6, nome: 'Marketing e vendas', tipo: 'despesa', classificacao_dre: 'despesas_operacionais', ativo: true },
      { id: 7, nome: 'Aporte de investidor', tipo: 'investimento', classificacao_dre: 'investimento', ativo: true },
      { id: 8, nome: 'Administrativo', tipo: 'despesa', classificacao_dre: 'despesas_operacionais', ativo: true },
    ],
  },

  contas_financeiras: {
    key: 'contas_financeiras',
    empresa: true,
    minPerfil: 'gerente',
    table: 'contas_financeiras',
    label: 'Contas Financeiras',
    singular: 'Conta financeira',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice: 'Onde o dinheiro entra e sai: caixa, conta bancária, Pix, cartão. O saldo é calculado com saldo inicial + lançamentos confirmados.',
    fields: [
      { name: 'nome', label: 'Nome da conta', type: 'text', required: true, unique: true, search: true, maxLength: 80, placeholder: 'Caixa, Banco Inter, Pix...' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'caixa',
        options: [
          { value: 'caixa', label: 'Caixa' },
          { value: 'banco', label: 'Banco' },
          { value: 'pix', label: 'Pix' },
          { value: 'cartao', label: 'Cartão' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'outro', label: 'Outro' },
        ],
      },
      { name: 'saldo_inicial', label: 'Saldo inicial', type: 'money', min: 0, default: 0, hint: 'Saldo na data em que a conta começou a ser usada no sistema.' },
      ativo,
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    mock: [
      { id: 1, nome: 'Caixa', tipo: 'caixa', saldo_inicial: 0, ativo: true },
      { id: 2, nome: 'Pix BROBOND', tipo: 'pix', saldo_inicial: 0, ativo: true },
    ],
  },

  investidores: {
    key: 'investidores',
    empresa: true,
    table: 'investidores',
    label: 'Investidores / Sócios',
    singular: 'Investidor ou sócio',
    labelFields: ['nome'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Cadastro dos investidores e sócios para registrar aportes, participação e distribuição de resultados.',
    fields: [
      { name: 'nome', label: 'Nome / Razão social', type: 'text', required: true, search: true, maxLength: 160, wide: true },
      { name: 'cnpj_cpf', label: 'CNPJ / CPF', type: 'document', search: true, maxLength: 20 },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        default: 'investidor',
        options: [
          { value: 'investidor', label: 'Investidor', tone: 'blue' },
          { value: 'socio', label: 'Sócio', tone: 'amber' },
          { value: 'emprestador', label: 'Emprestador', tone: 'red' },
        ],
      },
      { name: 'participacao_pct', label: 'Participação (%)', type: 'percent', min: 0, max: 100, default: 0, hint: 'Usada para distribuição de lucros.' },
      { name: 'email', label: 'E-mail', type: 'email', maxLength: 160 },
      { name: 'telefone', label: 'Telefone', type: 'phone', maxLength: 20 },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  aportes: {
    key: 'aportes',
    empresa: true,
    table: 'aportes',
    label: 'Aportes de Investidores',
    singular: 'Aporte',
    labelFields: ['id'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Capital inicial, aportes/rodadas, reinvestimento, empréstimo de sócio ou distribuição de lucro. O lançamento financeiro é gerado ao confirmar.',
    fields: [
      { name: 'investidor_id', label: 'Investidor / Sócio', type: 'ref', ref: 'investidores', required: true, search: true },
      { name: 'data', label: 'Data', type: 'date', required: true },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'aporte',
        options: [
          { value: 'capital_inicial', label: 'Capital inicial', tone: 'blue' },
          { value: 'aporte', label: 'Aporte / rodada', tone: 'green' },
          { value: 'reinvestimento', label: 'Reinvestimento', tone: 'amber' },
          { value: 'emprestimo_socio', label: 'Empréstimo de sócio', tone: 'red' },
          { value: 'distribuicao_lucro', label: 'Distribuição de lucro', tone: 'slate' },
        ],
      },
      { name: 'valor', label: 'Valor (R$)', type: 'money', required: true, min: 0.01 },
      {
        name: 'forma_pagamento',
        label: 'Forma de pagamento',
        type: 'select',
        default: 'pix',
        options: [
          { value: 'pix', label: 'Pix' },
          { value: 'transferencia', label: 'Transferência' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'dinheiro', label: 'Dinheiro' },
          { value: 'outros', label: 'Outros' },
        ],
      },
      { name: 'conta_id', label: 'Conta de destino', type: 'ref', ref: 'contas_financeiras', search: true, section: 'Financeiro' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'previsto',
        options: [
          { value: 'previsto', label: 'Previsto', tone: 'amber' },
          { value: 'confirmado', label: 'Confirmado', tone: 'green' },
          { value: 'estornado', label: 'Estornado', tone: 'red' },
        ],
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      { name: 'fin_lancamento_id', label: 'Lançamento financeiro', type: 'integer', readonly: true, list: false, form: false },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  lancamentos_financeiros: {
    key: 'lancamentos_financeiros',
    empresa: true,
    minPerfil: 'gerente',
    table: 'lancamentos_financeiros',
    label: 'Lançamentos Financeiros',
    singular: 'Lançamento financeiro',
    labelFields: ['descricao'],
    ops: ALL_OPS,
    images: { max: 4 },
    notice: 'Livro-caixa: receitas, despesas, investimentos e estornos. Lançamentos automáticos de vendas, compras e aportes podem ser editados aqui.',
    fields: [
      { name: 'data', label: 'Data', type: 'date', required: true, search: true },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'despesa',
        options: [
          { value: 'receita', label: 'Receita (entrada)', tone: 'green' },
          { value: 'despesa', label: 'Despesa (saída)', tone: 'red' },
          { value: 'investimento', label: 'Investimento / aporte (entrada)', tone: 'amber' },
          { value: 'estorno', label: 'Estorno / cancelamento', tone: 'slate' },
          { value: 'transferencia', label: 'Transferência entre contas (neutra no DRE)', tone: 'blue' },
        ],
      },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias_financeiras', search: true },
      { name: 'conta_id', label: 'Conta', type: 'ref', ref: 'contas_financeiras', search: true },
      { name: 'centro_custo_id', label: 'Centro de custo', type: 'ref', ref: 'centros_custo', search: true, list: false, section: 'Gerencial', hint: 'Rateio gerencial: Loja, Produção, Administrativo...' },
      // FINANCEIRO 3.0 — classificação contábil OPCIONAL: sem ela o lançamento
      // aparece em "sem classificação" no balancete, e nunca numa conta inventada.
      { name: 'conta_contabil_id', label: 'Conta contábil', type: 'ref', ref: 'plano_contas', search: true, list: false, section: 'Contábil', hint: 'Conta analítica do plano de contas da empresa.' },
      {
        name: 'natureza_lancamento',
        label: 'Débito / crédito',
        type: 'select',
        list: false,
        section: 'Contábil',
        options: [
          { value: 'debito', label: 'Débito', tone: 'blue' },
          { value: 'credito', label: 'Crédito', tone: 'green' },
        ],
        hint: 'Obrigatório junto com a conta contábil (o banco confere os dois).',
      },
      { name: 'documento_origem_recurso', label: 'Documento de origem', type: 'text', maxLength: 60, list: false, section: 'Contábil', hint: 'Recurso que gerou o lançamento (vendas, compras, aportes...).' },
      { name: 'documento_origem_id', label: 'Documento (id)', type: 'integer', min: 1, list: false, section: 'Contábil' },
      { name: 'partida_id', label: 'Partida (nº no lote)', type: 'integer', min: 1, list: false, section: 'Contábil', hint: 'Número do lançamento dentro do lote de importação contábil — agrupa débito e crédito da mesma entrada.' },
      { name: 'competencia', label: 'Competência', type: 'date', list: false, section: 'Contábil', hint: 'Mês de competência. Vazio = usa a data do lançamento no balancete.' },
      { name: 'descricao', label: 'Descrição', type: 'text', required: true, search: true, maxLength: 200, wide: true },
      { name: 'valor', label: 'Valor bruto (R$)', type: 'money', required: true, min: 0.01 },
      { name: 'taxa_pct', label: 'Taxa da operadora (%)', type: 'percent', min: 0, max: 99.99, default: 0, list: false, section: 'Gerencial', hint: 'Mercado Pago, cartão etc. O líquido (bruto − taxa) é o que entra na conta.' },
      { name: 'valor_liquido', label: 'Valor líquido (R$)', type: 'money', min: 0, section: 'Gerencial', hint: 'Calculado: valor − taxa. Editável para ajustar centavos.' },
      { name: 'data_baixa', label: 'Data da baixa', type: 'date', readonly: true, form: false, list: false, section: 'Financeiro' },
      { name: 'vencimento', label: 'Vencimento', type: 'date', list: false, section: 'Financeiro' },
      { name: 'parcela', label: 'Parcela', type: 'integer', min: 0, default: 1, list: false, section: 'Financeiro' },
      { name: 'total_parcelas', label: 'Total de parcelas', type: 'integer', min: 0, default: 1, list: false, section: 'Financeiro' },
      { name: 'referencia_recorrencia_id', label: 'Recorrência de origem', type: 'integer', list: false, form: false },
      {
        name: 'forma_pagamento',
        label: 'Forma de pagamento',
        type: 'select',
        list: false,
        options: [
          { value: 'pix', label: 'Pix' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'cartao_credito', label: 'Cartão de crédito' },
          { value: 'cartao_debito', label: 'Cartão de débito' },
          { value: 'dinheiro', label: 'Dinheiro' },
          { value: 'transferencia', label: 'Transferência' },
          { value: 'outros', label: 'Outros' },
        ],
      },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'confirmado',
        options: [
          { value: 'confirmado', label: 'Confirmado', tone: 'green' },
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
      },
      {
        name: 'referencia_tipo',
        label: 'Referência',
        type: 'select',
        list: false,
        options: [
          { value: 'venda', label: 'Venda' },
          { value: 'compra', label: 'Compra' },
          { value: 'aporte', label: 'Aporte' },
          { value: 'outro', label: 'Outro' },
        ],
      },
      { name: 'referencia_id', label: 'Registro de origem', type: 'integer', list: false },
      { name: 'comprovantes', label: 'Comprovantes', type: 'images', virtual: true, form: false, hint: 'Até 4 fotos: comprovante Pix, boleto, recibo...' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // FINANÇAS — Recorrência (aluguel, energia, folha, facção, assinaturas)
  // ----------------------------------------------------------------
  recorrencias_financeiras: {
    key: 'recorrencias_financeiras',
    empresa: true,
    minPerfil: 'gerente',
    table: 'recorrencias_financeiras',
    label: 'Recorrências Financeiras',
    singular: 'Recorrência financeira',
    labelFields: ['descricao'],
    ops: ALL_OPS,
    notice: 'Despesas ou receitas que se repetem: aluguel, energia, folha, facção, assinaturas. A geração é feita pelo agendador (cron) ou pelo botão "Gerar recorrencias" no Financeiro.',
    fields: [
      { name: 'descricao', label: 'Descrição', type: 'text', required: true, search: true, maxLength: 200, wide: true, placeholder: 'Aluguel da loja, Energia, Folha de costura...' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'despesa',
        options: [
          { value: 'receita', label: 'Receita', tone: 'green' },
          { value: 'despesa', label: 'Despesa', tone: 'red' },
          { value: 'investimento', label: 'Investimento', tone: 'amber' },
        ],
      },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias_financeiras', search: true },
      { name: 'conta_id', label: 'Conta', type: 'ref', ref: 'contas_financeiras', search: true },
      { name: 'centro_custo_id', label: 'Centro de custo', type: 'ref', ref: 'centros_custo', search: true, list: false },
      { name: 'valor', label: 'Valor (R$)', type: 'money', required: true, min: 0.01 },
      {
        name: 'forma_pagamento',
        label: 'Forma de pagamento',
        type: 'select',
        options: [
          { value: 'pix', label: 'Pix' },
          { value: 'boleto', label: 'Boleto' },
          { value: 'dinheiro', label: 'Dinheiro' },
          { value: 'transferencia', label: 'Transferência' },
          { value: 'outros', label: 'Outros' },
        ],
      },
      {
        name: 'frequencia',
        label: 'Frequência',
        type: 'select',
        required: true,
        default: 'mensal',
        options: [
          { value: 'semanal', label: 'Semanal' },
          { value: 'mensal', label: 'Mensal' },
          { value: 'anual', label: 'Anual' },
        ],
      },
      { name: 'dia', label: 'Dia de geração', type: 'integer', min: 1, max: 31, default: 1, hint: 'Ex.: 1 = todo dia 1, 10 = dia 10 (mensal).' },
      { name: 'proxima_geracao', label: 'Próxima geração', type: 'date', hint: 'Deixe vazio para calcular automaticamente.' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'inativo', label: 'Inativo', tone: 'amber' },
        ],
      },
      { name: 'ultimo_gerado_em', label: 'Última geração', type: 'datetime', readonly: true, form: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'descricao', dir: 'asc' },
    mock: [
      { id: 1, descricao: 'Aluguel da loja', tipo: 'despesa', categoria_id: 8, conta_id: 1, valor: 1800, forma_pagamento: 'boleto', frequencia: 'mensal', dia: 5, status: 'ativo' },
      { id: 2, descricao: 'Energia', tipo: 'despesa', categoria_id: 8, conta_id: 1, valor: 320, forma_pagamento: 'boleto', frequencia: 'mensal', dia: 10, status: 'ativo' },
      { id: 3, descricao: 'Facção de costura', tipo: 'despesa', categoria_id: 4, conta_id: 1, valor: 1500, forma_pagamento: 'pix', frequencia: 'mensal', dia: 1, status: 'ativo' },
    ],
  },

  // ----------------------------------------------------------------
  // FINANÇAS — Centros de custo (rateio gerencial) e transferências
  // ----------------------------------------------------------------
  /**
   * FISCAL 3.0 — OBRIGAÇÕES ACESSÓRIAS (cadastro da REGRA, por empresa).
   *
   * O que o ERP controla aqui é PRAZO e PROVA (competência, vencimento,
   * protocolo, arquivo). Nenhuma alíquota e nenhuma apuração: o motor
   * tributário continua em `fiscalRegras.ts`, alimentado por regra cadastrada.
   */
  fiscal_obrigacoes: {
    key: 'fiscal_obrigacoes',
    empresa: true,
    // O módulo de menu já era gerente; o RECURSO não era — a API respondia a
    // operador por outro caminho (RBAC_DERIVA_SOLTA). Obrigação fiscal é
    // informação de gestão: o servidor passa a exigir gerente.
    minPerfil: 'gerente',
    table: 'fiscal_obrigacoes',
    label: 'Obrigações fiscais',
    singular: 'Obrigação fiscal',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'Cadastro da REGRA da obrigação (periodicidade, dia de vencimento). O vencimento de cada competência é calculado — não se digita data de vencimento por mês.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 30, placeholder: 'SPED_FISCAL, DCTFWEB...', hint: 'Único por empresa (índice uq_fiscal_obrigacoes_empresa_codigo): duas empresas podem ter a mesma obrigação.' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'sped_fiscal',
        options: [
          { value: 'sped_fiscal', label: 'SPED Fiscal (EFD ICMS/IPI)' },
          { value: 'sped_contribuicoes', label: 'SPED Contribuições (EFD PIS/COFINS)' },
          { value: 'efd_reinf', label: 'EFD-Reinf' },
          { value: 'dctfweb', label: 'DCTFWeb' },
          { value: 'esocial', label: 'eSocial' },
          { value: 'sitfis', label: 'SITFIS' },
          { value: 'defis', label: 'DEFIS' },
          { value: 'das', label: 'DAS / Simples Nacional' },
          { value: 'nfe_mensal', label: 'NF-e (envio mensal)' },
          { value: 'outro', label: 'Outro' },
        ],
      },
      {
        name: 'periodicidade',
        label: 'Periodicidade',
        type: 'select',
        required: true,
        default: 'mensal',
        options: [
          { value: 'mensal', label: 'Mensal' },
          { value: 'trimestral', label: 'Trimestral' },
          { value: 'anual', label: 'Anual' },
          { value: 'eventual', label: 'Eventual' },
        ],
      },
      { name: 'dia_vencimento', label: 'Dia de vencimento', type: 'integer', required: true, default: 15, min: 1, max: 31, hint: 'Dia do mês SEGUINTE à competência (padrão das obrigações mensais).' },
      { name: 'inicio_competencia', label: 'Válida a partir de', type: 'date', list: false, hint: 'Competência inicial. Deixe em branco para valer em todas.' },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', list: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 1000, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['tipo', 'periodicidade', 'ativo'],
  },

  /**
   * SPED/EFD — histórico de tentativas. Recurso interno/read-only: endpoints
   * dedicados fazem as transições, idempotência e auditoria server-side.
   */
  fiscal_execucoes: {
    key: 'fiscal_execucoes', table: 'fiscal_execucoes', label: 'Execuções fiscais', singular: 'Execução fiscal',
    labelFields: ['periodo'], empresa: true, internal: true, minPerfil: 'gerente', ops: READ_ONLY,
    fields: [
      { name: 'obrigacao_id', label: 'Obrigação', type: 'ref', ref: 'fiscal_obrigacoes' },
      { name: 'periodo', label: 'Período', type: 'text' }, { name: 'status', label: 'Status', type: 'select', readonly: true, options: [ { value: 'PENDENTE', label: 'Pendente' }, { value: 'EM_PROCESSAMENTO', label: 'Em processamento' }, { value: 'VALIDADO', label: 'Validado' }, { value: 'ERRO', label: 'Erro' }, { value: 'ENTREGUE', label: 'Entregue' }, { value: 'NAO_SUPORTADO', label: 'Não suportado' } ] },
      { name: 'started_at', label: 'Início', type: 'datetime' }, { name: 'finished_at', label: 'Fim', type: 'datetime' },
      { name: 'executed_by', label: 'Executado por', type: 'ref', ref: 'usuarios' }, { name: 'versao', label: 'Versão', type: 'text' },
      { name: 'execution_hash', label: 'Hash da execução', type: 'text' }, { name: 'resultado', label: 'Resultado', type: 'textarea' },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },
  fiscal_execucao_evidencias: {
    key: 'fiscal_execucao_evidencias', table: 'fiscal_execucao_evidencias', label: 'Evidências fiscais', singular: 'Evidência fiscal',
    labelFields: ['arquivo_ref'], empresa: true, internal: true, minPerfil: 'gerente', ops: READ_ONLY,
    fields: [
      { name: 'execucao_id', label: 'Execução', type: 'integer' }, { name: 'arquivo_ref', label: 'Arquivo', type: 'text' },
      { name: 'hash_sha256', label: 'SHA-256', type: 'text' }, { name: 'tamanho_bytes', label: 'Tamanho em bytes', type: 'integer' },
      { name: 'timestamp', label: 'Registrado em', type: 'datetime' }, { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'resultado', label: 'Resultado', type: 'text' },
    ],
    orderBy: { field: 'timestamp', dir: 'desc' },
  },

  /**
   * FISCAL 3.0 — ENTREGAS DAS OBRIGAÇÕES (fato consumado, uma por competência).
   *
   * Escrita exclusivamente pelos endpoints de calendário
   * (`POST /api/fiscal/obrigacoes/:id/entregas`): a entrega e o status nascem
   * juntos, e "atrasada" nunca é gravada — é derivada do vencimento.
   */
  fiscal_obrigacao_entregas: {
    key: 'fiscal_obrigacao_entregas',
    table: 'fiscal_obrigacao_entregas',
    label: 'Entregas de obrigações',
    singular: 'Entrega de obrigação',
    labelFields: ['competencia'],
    empresa: true,
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'obrigacao_id', label: 'Obrigação', type: 'ref', ref: 'fiscal_obrigacoes', required: true, search: true },
      { name: 'competencia', label: 'Competência', type: 'text', required: true, maxLength: 7, placeholder: 'AAAA-MM' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'pendente',
        options: [
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'entregue', label: 'Entregue', tone: 'green' },
          { value: 'atrasada', label: 'Atrasada', tone: 'red' },
          { value: 'dispensada', label: 'Dispensada', tone: 'slate' },
        ],
      },
      { name: 'protocolo', label: 'Protocolo', type: 'text', maxLength: 80, search: true },
      { name: 'arquivo_ref', label: 'Arquivo / referência', type: 'text', maxLength: 240, list: false },
      { name: 'entregue_em', label: 'Entregue em', type: 'datetime', readonly: true, list: false },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios' },
      { name: 'motivo_dispensa', label: 'Motivo da dispensa', type: 'textarea', maxLength: 500, list: false, wide: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 1000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'competencia', dir: 'desc' },
  },

  /**
   * FINANCEIRO 3.0 — PLANO DE CONTAS (estrutura para contabilidade).
   *
   * Cadastro da EMPRESA (o plano é do contador, não do código): código,
   * natureza, sintética/analítica e conta-pai. NÃO existe plano padrão semeado
   * e NENHUM lançamento é classificado automaticamente — sem conta mapeada, o
   * lançamento aparece em “sem classificação” no balancete.
   */
  plano_contas: {
    key: 'plano_contas',
    empresa: true,
    minPerfil: 'gerente',
    table: 'plano_contas',
    label: 'Plano de Contas',
    singular: 'Conta contábil',
    labelFields: ['codigo', 'nome'],
    ops: ALL_OPS,
    notice:
      'Estrutura contábil da empresa. O BROBOND não é um sistema contábil: aqui mora a classificação que o contador usa, não apuração de imposto.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 30, placeholder: '1.1.01, 4.01...', hint: 'Único por empresa (índice uq_plano_contas_empresa_codigo): o mesmo código existe em planos de empresas diferentes.' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      {
        name: 'natureza',
        label: 'Natureza',
        type: 'select',
        required: true,
        default: 'despesa',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'blue' },
          { value: 'passivo', label: 'Passivo', tone: 'red' },
          { value: 'patrimonio_liquido', label: 'Patrimônio líquido', tone: 'slate' },
          { value: 'receita', label: 'Receita', tone: 'green' },
          { value: 'despesa', label: 'Despesa', tone: 'amber' },
          { value: 'custo', label: 'Custo', tone: 'amber' },
        ],
      },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'analitica',
        options: [
          { value: 'sintetica', label: 'Sintética (agrupa)' },
          { value: 'analitica', label: 'Analítica (recebe lançamento)' },
        ],
        hint: 'Só conta analítica pode receber lançamento; a sintética existe para totalizar.',
      },
      { name: 'pai_id', label: 'Conta-pai', type: 'ref', ref: 'plano_contas', list: false },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'codigo', dir: 'asc' },
    filterFields: ['natureza', 'tipo', 'ativo'],
  },

  centros_custo: {
    key: 'centros_custo',
    empresa: true,
    minPerfil: 'gerente',
    table: 'centros_custo',
    label: 'Centros de Custo',
    singular: 'Centro de custo',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice: 'Rateio gerencial: separa o resultado por área (Loja, Produção/Facção, Administrativo, Marketing...). Vincule nos lançamentos e recorrências.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, unique: true, search: true, maxLength: 20, placeholder: 'LOJA, PROD, ADM...' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Loja, Produção, Administrativo...' },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      ativo,
      ...auditFields,
    ],
    orderBy: { field: 'codigo', dir: 'asc' },
    mock: [
      { id: 1, codigo: 'LOJA', nome: 'Loja / Comercial', ativo: true },
      { id: 2, codigo: 'PROD', nome: 'Produção / Facção', ativo: true },
      { id: 3, codigo: 'ADM', nome: 'Administrativo', ativo: true },
    ],
  },

  transferencias_financeiras: {
    key: 'transferencias_financeiras',
    empresa: true,
    minPerfil: 'gerente',
    table: 'transferencias_financeiras',
    label: 'Transferências entre Contas',
    singular: 'Transferência',
    labelFields: ['id'],
    ops: ALL_OPS,
    notice:
      'Tira dinheiro de uma conta e coloca em outra (Caixa → Banco Inter, Mercado Pago → Banco Inter...). Gera um par de lançamentos do tipo "transferencia", que não polui receitas nem despesas do DRE. Cancelar uma transferência cancela o par sem apagar o histórico.',
    fields: [
      { name: 'data', label: 'Data', type: 'date', required: true, search: true },
      { name: 'conta_origem_id', label: 'Conta de origem', type: 'ref', ref: 'contas_financeiras', required: true, search: true },
      { name: 'conta_destino_id', label: 'Conta de destino', type: 'ref', ref: 'contas_financeiras', required: true, search: true },
      { name: 'valor', label: 'Valor (R$)', type: 'money', required: true, min: 0.01 },
      { name: 'descricao', label: 'Descrição', type: 'text', search: true, maxLength: 200, wide: true, placeholder: 'Ex.: depósito do caixa, repasse do Mercado Pago...' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'confirmado',
        options: [
          { value: 'confirmado', label: 'Confirmada', tone: 'green' },
          { value: 'cancelado', label: 'Cancelada', tone: 'red' },
        ],
      },
      { name: 'lancamento_saida_id', label: 'Lançamento de saída', type: 'integer', readonly: true, list: false, form: false },
      { name: 'lancamento_entrada_id', label: 'Lançamento de entrada', type: 'integer', readonly: true, list: false, form: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
    mock: [
      { id: 1, data: '2026-09-01', conta_origem_id: 1, conta_destino_id: 2, valor: 500, descricao: 'Depósito do caixa no banco', status: 'confirmado' },
    ],
  },

  // ----------------------------------------------------------------
  // FASE P1 — listas de preço, propostas, PDV, logística, expedição,
  // devolução e recebimento parcial de compras.
  // ----------------------------------------------------------------

  listas_preco: {
    key: 'listas_preco',
    empresa: true,
    table: 'listas_preco',
    label: 'Listas de Preço',
    singular: 'Lista de preço',
    labelFields: ['nome'],
    // UX-02.1: o menu já anunciava gerente/admin; o servidor passa a
    // declarar a mesma alçada. Sem isso, esconder o item era a única barreira.
    minPerfil: 'gerente',
    ops: ALL_OPS,
    detail: true,
    notice:
      'A lista ATIVA com MAIOR prioridade e dentro da vigência vence; em empate, a mais recente. O preço aplicado é congelado no item da venda — mudar a lista depois não reescreve o que já foi vendido.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Atacado SP, Varejo balcão, Black Friday...' },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, hint: 'Maior vence. Empate: a lista mais recente.' },
      { name: 'inicio_em', label: 'Válida de', type: 'date' },
      { name: 'fim_em', label: 'Válida até', type: 'date' },
      ativo,
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', list: false, form: false, readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'prioridade', dir: 'desc' },
  },

  lista_preco_itens: {
    key: 'lista_preco_itens',
    empresa: true,
    internal: true,
    table: 'lista_preco_itens',
    label: 'Preços da Lista',
    singular: 'Preço da lista',
    labelFields: ['produto_id'],
    ops: { create: false, update: false, delete: false },
    fields: [
      { name: 'lista_id', label: 'Lista', type: 'ref', ref: 'listas_preco' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'preco', label: 'Preço (R$)', type: 'money', min: 0 },
      ...auditFields,
    ],
  },

  // ------------------------------------------------------------------
  // COMMERCE ENGINE (0118) — preço por condição de pagamento, preço mínimo
  // e memória de precificação.
  // ------------------------------------------------------------------
  condicoes_pagamento: {
    key: 'condicoes_pagamento',
    empresa: true,
    table: 'condicoes_pagamento',
    label: 'Condições de pagamento',
    singular: 'Condição de pagamento',
    labelFields: ['nome'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Estrutura de COMO se paga (pix, boleto 30/60/90, cartão). O preço de cada condição vive em "Preços por condição". Não contém fórmula: é cadastro.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, search: true, maxLength: 40, pattern: '^[a-z0-9_]+$', patternMessage: 'Use apenas minúsculas, números e _ (ex.: boleto_30_60).', placeholder: 'pix, boleto_30, cartao_credito_30_60' },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 80, placeholder: 'Boleto 30/60 dias' },
      { name: 'canal', label: 'Canal', type: 'select', default: 'todos', options: [
        { value: 'todos', label: 'Todos' }, { value: 'atacado', label: 'Atacado' }, { value: 'varejo', label: 'Varejo' },
      ] },
      { name: 'parcelas', label: 'Parcelas', type: 'integer', default: 1, min: 1 },
      { name: 'prazo_dias', label: 'Prazo do 1º vencimento (dias)', type: 'integer', default: 0, min: 0 },
      ativo, ...auditFields,
    ],
    orderBy: { field: 'codigo', dir: 'asc' },
  },

  produto_precos_condicao: {
    key: 'produto_precos_condicao',
    empresa: true,
    table: 'produto_precos_condicao',
    label: 'Preços por condição',
    singular: 'Preço por condição',
    labelFields: ['produto_id', 'condicao'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Preço final calculado pelo ERP para canal, condição de pagamento e faixa de quantidade. A memória conserva custo, margem e fator financeiro usados; reimportações versionam alterações.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'canal', label: 'Canal', type: 'select', required: true, options: [
        { value: 'atacado', label: 'Atacado' }, { value: 'varejo', label: 'Varejo' },
      ] },
      { name: 'condicao', label: 'Condição', type: 'text', required: true, search: true, maxLength: 40 },
      { name: 'quantidade_minima', label: 'Quantidade mínima da faixa', type: 'integer', min: 1, default: 1 },
      { name: 'preco', label: 'Preço final unitário (R$)', type: 'money', required: true, min: 0 },
      { name: 'margem_pct', label: 'Margem bruta efetiva (%)', type: 'number', readonly: true },
      { name: 'ajuste_pct', label: 'Ajuste financeiro (%)', type: 'number', readonly: true },
      { name: 'regra_calculo', label: 'Memória da fórmula', type: 'json', readonly: true, list: false, wide: true },
      { name: 'origem', label: 'Origem', type: 'text', maxLength: 40, default: 'planilha_calculada', hint: 'Indica a regra que formou o preço.' },
      { name: 'vigencia_inicio', label: 'Vigente desde', type: 'date', hint: 'Data em que este preço passou a valer. Reimportar FECHA a vigência anterior e abre uma nova.' },
      { name: 'vigencia_fim', label: 'Vigente até', type: 'date', readonly: true, hint: 'Preenchida quando o preço é substituído. Linha com data é HISTÓRICO — nunca apagada.' },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'atualizado_por', label: 'Atualizado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'produto_id', dir: 'asc' },
  },

  produto_precos_condicao_historico: {
    key: 'produto_precos_condicao_historico',
    empresa: true,
    internal: true,
    table: 'produto_precos_condicao_historico',
    label: 'Histórico de preços por condição',
    singular: 'Mudança de preço por condição',
    labelFields: ['produto_id', 'condicao'],
    ops: READ_ONLY,
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'canal', label: 'Canal', type: 'select', options: [{ value: 'atacado', label: 'Atacado' }, { value: 'varejo', label: 'Varejo' }] },
      { name: 'condicao', label: 'Condição', type: 'text' },
      { name: 'quantidade_minima', label: 'Quantidade mínima da faixa', type: 'integer', min: 1, default: 1 },
      { name: 'preco_anterior', label: 'Preço anterior', type: 'money' },
      { name: 'preco_novo', label: 'Preço novo', type: 'money' },
      { name: 'margem_pct', label: 'Margem bruta efetiva (%)', type: 'number' },
      { name: 'ajuste_pct', label: 'Ajuste financeiro (%)', type: 'number' },
      { name: 'regra_calculo', label: 'Memória da fórmula', type: 'json', list: false, wide: true },
      { name: 'vigencia_inicio', label: 'Vigente desde', type: 'date' },
      { name: 'vigencia_fim', label: 'Vigente até', type: 'date' },
      { name: 'origem', label: 'Origem', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  politica_comercial_descontos_cumulativos: {
    key: 'politica_comercial_descontos_cumulativos',
    empresa: true,
    table: 'politica_comercial_descontos_cumulativos',
    label: 'Descontos cumulativos autorizados',
    singular: 'Desconto cumulativo',
    labelFields: ['nome'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Autorização EXPLÍCITA para um desconto adicional incidir sobre um preço OFICIAL por condição. Sem regra que case (e sem política com "autoriza_cumulativo"), o preço da condição é FINAL — nada de desconto sobre desconto silencioso.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, wide: true, placeholder: 'Acordo Boleto 30/60 — cliente X' },
      { name: 'escopo', label: 'Aplicar por', type: 'select', required: true, default: 'geral', options: [
        { value: 'geral', label: 'Geral' }, { value: 'canal', label: 'Canal' }, { value: 'condicao', label: 'Condição' }, { value: 'cliente', label: 'Cliente' }, { value: 'produto', label: 'Produto' },
      ] },
      { name: 'canal', label: 'Canal', type: 'select', options: [{ value: 'todos', label: 'Todos' }, { value: 'varejo', label: 'Varejo' }, { value: 'atacado', label: 'Atacado' }] },
      { name: 'condicao', label: 'Condição', type: 'text', maxLength: 40, hint: 'Só quando o escopo é "Condição".' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true, hint: 'Só quando o escopo é "Cliente".' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', search: true, hint: 'Só quando o escopo é "Produto".' },
      { name: 'desconto_pct', label: 'Desconto adicional (%)', type: 'percent', default: 0, min: 0, max: 100 },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, hint: 'Desempata regras do mesmo escopo. Maior número vence.' },
      { name: 'inicio_em', label: 'Início da vigência', type: 'date' },
      { name: 'fim_em', label: 'Fim da vigência', type: 'date' },
      ativo, ...auditFields,
    ],
    orderBy: { field: 'prioridade', dir: 'desc' },
  },

  politica_preco_minimo: {
    key: 'politica_preco_minimo',
    empresa: true,
    table: 'politica_preco_minimo',
    label: 'Preço mínimo e alçada',
    singular: 'Política de preço mínimo',
    labelFields: ['empresa_id'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'Parâmetro de BLOQUEIO. Nasce desligado: enquanto "bloqueio_ativo" for falso, o motor apenas INFORMA a margem. Ligar só com limite validado pelo Diretor — a missão proíbe inventar margem mínima.',
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'ref', ref: 'empresas' },
      { name: 'margem_minima_pct', label: 'Margem mínima (%)', type: 'percent', min: -100, max: 100, hint: 'Vazio = sem limite. Só bloqueia com o bloqueio ligado.' },
      { name: 'desconto_max_pct', label: 'Desconto máximo (%)', type: 'percent', min: 0, max: 100, hint: 'Vazio = sem limite.' },
      { name: 'bloqueio_ativo', label: 'Bloqueio ativo', type: 'boolean', default: false, hint: 'Falso (padrão) = apenas informa; não bloqueia venda.' },
      { name: 'exige_justificativa', label: 'Exige justificativa', type: 'boolean', default: true },
      { name: 'atualizado_por', label: 'Atualizado por', type: 'ref', ref: 'usuarios', list: false, readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'empresa_id', dir: 'asc' },
  },

  precificacao_memoria: {
    key: 'precificacao_memoria',
    empresa: true,
    table: 'precificacao_memoria',
    label: 'Memória de precificação',
    singular: 'Memória de precificação',
    labelFields: ['produto_id', 'canal'],
    ops: READ_ONLY,
    notice:
      'Append-only: registra a ORIGEM de cada preço aplicado (lista, condição, descontos, custo, impostos, frete, taxas e margem). É o "por que este preço?" — nunca recalculado silenciosamente.',
    fields: [
      { name: 'canal', label: 'Canal', type: 'select', options: [
        { value: 'atacado', label: 'Atacado' }, { value: 'varejo', label: 'Varejo' }, { value: 'todos', label: 'Todos' },
      ] },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes' },
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', list: false },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', search: true },
      { name: 'quantidade', label: 'Quantidade', type: 'integer' },
      { name: 'condicao', label: 'Condição', type: 'text' },
      { name: 'preco_lista', label: 'Preço de lista', type: 'money' },
      { name: 'preco_aplicado', label: 'Preço aplicado', type: 'money' },
      { name: 'desconto_pct', label: 'Desconto (%)', type: 'percent' },
      { name: 'custo', label: 'Custo', type: 'money' },
      { name: 'impostos', label: 'Impostos', type: 'money' },
      { name: 'frete', label: 'Frete', type: 'money' },
      { name: 'taxas', label: 'Taxas', type: 'money' },
      { name: 'margem_valor', label: 'Margem (R$)', type: 'money' },
      { name: 'margem_pct', label: 'Margem (%)', type: 'percent' },
      { name: 'origem_preco', label: 'Origem do preço', type: 'text', maxLength: 40 },
      { name: 'regras', label: 'Regras aplicadas', type: 'json', list: false, readonly: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  listas_preco_historico: {
    key: 'listas_preco_historico',
    empresa: true,
    internal: true,
    table: 'listas_preco_historico',
    label: 'Histórico de Preços',
    singular: 'Mudança de preço',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'lista_id', label: 'Lista', type: 'ref', ref: 'listas_preco' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'preco_anterior', label: 'Preço anterior', type: 'money' },
      { name: 'preco_novo', label: 'Preço novo', type: 'money' },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  propostas: {
    key: 'propostas',
    empresa: true,
    // A06-14: o representante só lê as próprias propostas.
    escopo: 'representante_id',
    table: 'propostas',
    label: 'Propostas Comerciais',
    singular: 'Proposta',
    labelFields: ['id'],
    ops: { create: true, update: false, delete: true },
    detail: true,
    notice:
      'Rascunho → Enviada → Aprovada → Convertida em pedido. O total é calculado pelo servidor e a conversão é idempotente: repetir a conversão devolve o mesmo pedido, nunca um segundo.',
    fields: [
      { name: 'numero', label: 'Número', type: 'text', maxLength: 40, search: true },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, search: true },
      { name: 'representante_id', label: 'Vendedor', type: 'ref', ref: 'representantes', search: true },
      { name: 'data', label: 'Data', type: 'date', required: true },
      { name: 'valida_ate', label: 'Válida até', type: 'date', hint: 'Obrigatória para enviar. Aprovada e vencida vira "expirada".' },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'rascunho',
        form: false,
        readonly: true,
        options: [
          { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
          { value: 'enviada', label: 'Enviada', tone: 'blue' },
          { value: 'aprovada', label: 'Aprovada', tone: 'amber' },
          { value: 'convertida', label: 'Convertida', tone: 'green' },
          { value: 'recusada', label: 'Recusada', tone: 'red' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
          { value: 'expirada', label: 'Expirada', tone: 'slate' },
        ],
      },
      { name: 'condicao_pagamento', label: 'Condição de pagamento', type: 'text', maxLength: 60, list: false, placeholder: 'À vista, 30/60 dias...' },
      { name: 'desconto', label: 'Desconto (R$)', type: 'money', min: 0, default: 0, list: false },
      { name: 'frete', label: 'Frete (R$)', type: 'money', min: 0, default: 0, list: false },
      { name: 'total', label: 'Total (R$)', type: 'money', readonly: true, hint: 'Calculado pelo servidor a partir dos itens.' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      { name: 'venda_id', label: 'Pedido gerado', type: 'ref', ref: 'vendas', readonly: true, form: false, list: false },
      { name: 'convertido_em', label: 'Convertida em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'convertido_por', label: 'Convertida por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'recusado_motivo', label: 'Motivo da recusa', type: 'text', readonly: true, form: false, list: false },
      { name: 'recusado_em', label: 'Recusada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'cancelado_em', label: 'Cancelada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  proposta_itens: {
    key: 'proposta_itens',
    empresa: true,
    internal: true,
    table: 'proposta_itens',
    label: 'Itens da Proposta',
    singular: 'Item da proposta',
    labelFields: ['produto_id'],
    ops: { create: false, update: false, delete: false },
    fields: [
      { name: 'proposta_id', label: 'Proposta', type: 'ref', ref: 'propostas' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'quantidade', label: 'Quantidade', type: 'number', min: 0 },
      { name: 'preco_unitario', label: 'Preço unitário', type: 'money', min: 0 },
      { name: 'desconto_pct', label: 'Desconto (%)', type: 'percent', min: 0, max: 100 },
      { name: 'subtotal', label: 'Subtotal', type: 'money', readonly: true },
      { name: 'lista_preco_id', label: 'Lista de preço', type: 'ref', ref: 'listas_preco', readonly: true, form: false },
      { name: 'preco_tabela', label: 'Preço de tabela', type: 'money', readonly: true, form: false },
    ],
  },

  proposta_eventos: {
    key: 'proposta_eventos',
    empresa: true,
    internal: true,
    table: 'proposta_eventos',
    label: 'Eventos da Proposta',
    singular: 'Evento da proposta',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'proposta_id', label: 'Proposta', type: 'ref', ref: 'propostas' },
      { name: 'de_status', label: 'De', type: 'text' },
      { name: 'para_status', label: 'Para', type: 'text' },
      { name: 'mensagem', label: 'Mensagem', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'asc' },
  },

  pdv_caixas: {
    key: 'pdv_caixas',
    empresa: true,
    table: 'pdv_caixas',
    label: 'Caixas do PDV',
    singular: 'Caixa do PDV',
    labelFields: ['numero'],
    // Abertura, suprimento, sangria e fechamento mexem em DINHEIRO: são de
    // gerência. O operador vende no caixa aberto; quem responde pela gaveta é
    // gerente ou admin. (O CRUD genérico continua fechado — ver checkFluxo.)
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    detail: true,
    notice:
      'Abra o caixa com o troco inicial e feche informando o valor contado. O sistema compara com o esperado (abertura + dinheiro + suprimentos − sangrias) e registra a diferença — fechar não apaga a divergência.',
    fields: [
      { name: 'numero', label: 'Terminal', type: 'text', required: true, search: true, maxLength: 40 },
      { name: 'usuario_id', label: 'Operador', type: 'ref', ref: 'usuarios', search: true },
      { name: 'local', label: 'Local de saída', type: 'text', maxLength: 60, list: false },
      { name: 'local_id', label: 'Local canônico', type: 'ref', ref: 'locais', list: false, form: false, readonly: true },
      { name: 'abertura_em', label: 'Aberto em', type: 'datetime', readonly: true },
      { name: 'fechamento_em', label: 'Fechado em', type: 'datetime', readonly: true },
      { name: 'valor_abertura', label: 'Troco inicial (R$)', type: 'money', min: 0, readonly: true },
      { name: 'valor_fechamento', label: 'Contado (R$)', type: 'money', readonly: true },
      { name: 'valor_sistema', label: 'Esperado (R$)', type: 'money', readonly: true },
      { name: 'diferenca', label: 'Diferença (R$)', type: 'money', readonly: true },
      // Quem fechou. A coluna existe desde a 0024; sem declará-la o campo era
      // descartado no INSERT/UPDATE (os dois stores montam a lista de colunas a
      // partir daqui) e o fechamento ficava sem autor registrado.
      { name: 'fechado_por', label: 'Fechado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'aberto',
        readonly: true,
        options: [
          { value: 'aberto', label: 'Aberto', tone: 'green' },
          { value: 'fechado', label: 'Fechado', tone: 'slate' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'abertura_em', dir: 'desc' },
  },

  pdv_pagamentos: {
    key: 'pdv_pagamentos',
    empresa: true,
    internal: true,
    table: 'pdv_pagamentos',
    label: 'Pagamentos do PDV',
    singular: 'Pagamento',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas' },
      { name: 'caixa_id', label: 'Caixa', type: 'ref', ref: 'pdv_caixas' },
      { name: 'forma', label: 'Forma', type: 'text' },
      { name: 'valor', label: 'Valor', type: 'money' },
      { name: 'valor_informado', label: 'Valor informado', type: 'money', list: false, form: false, readonly: true },
      { name: 'parcelas', label: 'Parcelas', type: 'integer' },
      { name: 'nsu', label: 'NSU / comprovante', type: 'text' },
      { name: 'bandeira', label: 'Bandeira', type: 'text' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  pdv_caixa_movimentos: {
    key: 'pdv_caixa_movimentos',
    empresa: true,
    internal: true,
    table: 'pdv_caixa_movimentos',
    label: 'Movimentos do Caixa',
    singular: 'Movimento do caixa',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'caixa_id', label: 'Caixa', type: 'ref', ref: 'pdv_caixas' },
      { name: 'tipo', label: 'Tipo', type: 'select', options: [{ value: 'suprimento', label: 'Suprimento (troco)' }, { value: 'sangria', label: 'Sangria (retirada)' }] },
      { name: 'valor', label: 'Valor', type: 'money' },
      { name: 'motivo', label: 'Motivo', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  envios: {
    key: 'envios',
    empresa: true,
    table: 'envios',
    label: 'Envios',
    singular: 'Envio',
    labelFields: ['id'],
    // UX-02.1: alinhado ao módulo de Envios (gerente/admin). A configuração
    // de credenciais continua com guarda admin própria em logistica.ts.
    minPerfil: 'gerente',
    ops: { create: false, update: true, delete: false },
    detail: true,
    notice:
      'O envio só é marcado como "postado" quando existe código de rastreamento ou referência do provedor. Sem transportadora configurada, ele fica PENDENTE com o motivo — o sistema nunca finge que postou.',
    fields: [
      { name: 'venda_id', label: 'Pedido', type: 'ref', ref: 'vendas', search: true },
      { name: 'provider', label: 'Provedor', type: 'text', maxLength: 20, search: true },
      { name: 'servico', label: 'Serviço', type: 'text', maxLength: 40 },
      { name: 'codigo_rastreamento', label: 'Rastreamento', type: 'text', maxLength: 60, search: true },
      { name: 'provider_ref', label: 'Ref. no provedor', type: 'text', list: false, form: false, readonly: true },
      { name: 'etiqueta_url', label: 'Etiqueta', type: 'text', list: false, form: false },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'pendente',
        options: [
          { value: 'pendente', label: 'Pendente', tone: 'amber' },
          { value: 'cotado', label: 'Cotado', tone: 'blue' },
          { value: 'pronto_expedicao', label: 'Pronto para expedição', tone: 'blue' },
          { value: 'separacao', label: 'Em separação', tone: 'blue' },
          { value: 'embalada', label: 'Embalada', tone: 'blue' },
          { value: 'etiqueta_pendente', label: 'Etiqueta pendente', tone: 'amber' },
          { value: 'etiqueta_gerada', label: 'Etiqueta gerada', tone: 'blue' },
          { value: 'gerado', label: 'Gerado', tone: 'blue' },
          { value: 'postado', label: 'Postado', tone: 'green' },
          { value: 'em_transito', label: 'Em trânsito', tone: 'green' },
          { value: 'em_rota', label: 'Em rota de entrega', tone: 'green' },
          { value: 'entregue', label: 'Entregue', tone: 'green' },
          { value: 'tentativa_falha', label: 'Tentativa de entrega frustrada', tone: 'amber' },
          { value: 'devolvido', label: 'Devolvido', tone: 'amber' },
          { value: 'extraviado', label: 'Extraviado', tone: 'red' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
          { value: 'erro', label: 'Erro', tone: 'red' },
        ],
      },
      { name: 'custo', label: 'Custo (R$)', type: 'money', min: 0 },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, list: true, form: false, options: [
        { value: 'RETAIL', label: 'Varejo', tone: 'blue' },
        { value: 'WHOLESALE', label: 'Atacado', tone: 'green' },
      ] },
      { name: 'modalidade', label: 'Modalidade', type: 'text', maxLength: 30, list: false, form: false, readonly: true },
      { name: 'quote_id', label: 'Cotação', type: 'integer', list: false, form: false, readonly: true },
      { name: 'servico_nome', label: 'Serviço', type: 'text', maxLength: 80, list: false, form: false, readonly: true },
      { name: 'custo_previsto', label: 'Custo previsto (R$)', type: 'money', min: 0, list: false, form: false },
      { name: 'custo_efetivo', label: 'Custo efetivo (R$)', type: 'money', min: 0, list: false, form: false },
      { name: 'peso_g', label: 'Peso (g)', type: 'integer', list: false, form: false },
      { name: 'volumes', label: 'Volumes', type: 'integer', list: false, form: false },
      { name: 'cep_destino', label: 'CEP destino', type: 'cep', list: false, form: false },
      { name: 'prazo_dias', label: 'Prazo (dias)', type: 'integer', list: false },
      { name: 'erro', label: 'Erro / motivo', type: 'text', list: false, form: false, readonly: true },
      // A coluna existe desde a 0024 e carrega o índice parcial único
      // (empresa_id, idempotency_key). Sem declará-la aqui, os dois stores
      // montam a lista de colunas a partir deste array e o INSERT a descartava —
      // a busca por chave nunca achava nada e cada chamada criava uma remessa
      // nova, quebrando justamente a idempotência que ela garante.
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 120, list: false, form: false, readonly: true },
      { name: 'criado_por', label: 'Gerado por', type: 'ref', ref: 'usuarios', readonly: true, list: false, form: false },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  envio_eventos: {
    key: 'envio_eventos',
    empresa: true,
    internal: true,
    table: 'envio_eventos',
    label: 'Eventos do Envio',
    singular: 'Evento do envio',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'envio_id', label: 'Envio', type: 'ref', ref: 'envios' },
      { name: 'de_status', label: 'De', type: 'text' },
      { name: 'para_status', label: 'Para', type: 'text' },
      { name: 'status_normalizado', label: 'Status normalizado', type: 'text', list: false, form: false, readonly: true },
      { name: 'codigo', label: 'Código', type: 'text' },
      { name: 'external_code', label: 'Código externo', type: 'text', list: false, form: false, readonly: true },
      { name: 'origem', label: 'Origem', type: 'text', maxLength: 30, list: false, form: false, readonly: true },
      { name: 'dedupe_key', label: 'Chave de dedupe', type: 'text', list: false, form: false, readonly: true },
      { name: 'mensagem', label: 'Mensagem', type: 'text' },
      { name: 'local', label: 'Local', type: 'text' },
      // Payload bruto do evento vindo do provedor (JSONB). Sem declará-lo o
      // INSERT descartava a evidência que o provedor devolveu no rastreio.
      { name: 'payload', label: 'Dados do provedor', type: 'json', readonly: true, form: false, list: false },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'asc' },
  },

  expedicao_eventos: {
    key: 'expedicao_eventos',
    empresa: true,
    internal: true,
    table: 'expedicao_eventos',
    label: 'Eventos de Expedição',
    singular: 'Evento de expedição',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'venda_id', label: 'Pedido', type: 'ref', ref: 'vendas' },
      { name: 'etapa', label: 'Etapa', type: 'text' },
      { name: 'de_etapa', label: 'De', type: 'text' },
      { name: 'resultado', label: 'Resultado', type: 'select', options: [{ value: 'ok', label: 'OK', tone: 'green' }, { value: 'divergencia', label: 'Divergência', tone: 'red' }, { value: 'erro', label: 'Erro', tone: 'red' }] },
      { name: 'mensagem', label: 'Mensagem', type: 'text' },
      // Detalhe estruturado do evento (JSONB): o que foi lido na conferência,
      // o que divergiu, o motivo da divergência.
      { name: 'dados', label: 'Dados do evento', type: 'json', readonly: true, form: false, list: false },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'asc' },
  },

  divergencias_conferencia: {
    key: 'divergencias_conferencia',
    empresa: true,
    table: 'divergencias_conferencia',
    label: 'Divergências de Conferência',
    singular: 'Divergência',
    labelFields: ['id'],
    ops: { create: false, update: true, delete: false },
    notice: 'Registrada automaticamente quando a conferência física não bate com o pedido — inclusive quando a conferência é abortada. É a auditoria da separação.',
    fields: [
      { name: 'venda_id', label: 'Pedido', type: 'ref', ref: 'vendas', search: true },
      { name: 'usuario_id', label: 'Conferido por', type: 'ref', ref: 'usuarios' },
      // O QUE divergiu. `esperado`/`lido` são NOT NULL no banco: sem declará-las
      // aqui o INSERT descartava o conteúdo e a conferência reprovada era
      // gravada sem nenhum rastro do motivo — exatamente o que a auditoria da
      // divergência existe para impedir.
      { name: 'esperado', label: 'Esperado', type: 'json', required: true, form: false, list: false },
      { name: 'lido', label: 'Lido', type: 'json', required: true, form: false, list: false },
      { name: 'faltando', label: 'Faltando', type: 'json', form: false, list: false },
      { name: 'sobrando', label: 'Sobrando', type: 'json', form: false, list: false },
      { name: 'resolvido_em', label: 'Resolvida em', type: 'datetime', readonly: true },
      { name: 'resolvido_por', label: 'Resolvida por', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      { name: 'resolucao', label: 'Resolução', type: 'text', maxLength: 500, list: false, wide: true },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  devolucoes: {
    key: 'devolucoes',
    empresa: true,
    table: 'devolucoes',
    label: 'Devoluções',
    singular: 'Devolução',
    labelFields: ['id'],
    ops: { create: false, update: false, delete: false },
    detail: true,
    notice:
      'Solicitada → Autorizada → Em trânsito → Recebida. Mercadoria sem código de rastreamento NÃO entra no estoque, e o estoque só sobe uma vez por devolução.',
    fields: [
      { name: 'payment_intent_id', label: 'Pagamento original', type: 'integer', readonly: true, form: false },
      { name: 'refund_amount', label: 'Refund (centavos)', type: 'integer', readonly: true, form: false },
      { name: 'refund_estado', label: 'Estado do refund', type: 'text', readonly: true, form: false },
      { name: 'numero', label: 'Número', type: 'text', maxLength: 40, search: true },
      { name: 'venda_id', label: 'Pedido original', type: 'ref', ref: 'vendas', search: true },
      // E4.2.1: chave de idempotência da criação (índice único parcial por empresa). Sem
      // declará-la aqui o INSERT a descarta e a repetição criaria outra devolução.
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 120, list: false, form: false, readonly: true },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'solicitada',
        readonly: true,
        options: [
          { value: 'solicitada', label: 'Solicitada', tone: 'blue' },
          { value: 'autorizada', label: 'Autorizada', tone: 'amber' },
          { value: 'em_transito', label: 'Em trânsito', tone: 'amber' },
          { value: 'recebida', label: 'Recebida', tone: 'green' },
          { value: 'recusada', label: 'Recusada', tone: 'red' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
      },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        default: 'devolucao',
        options: [
          { value: 'devolucao', label: 'Devolução' },
          { value: 'troca', label: 'Troca' },
          { value: 'garantia', label: 'Garantia' },
          { value: 'arrependimento', label: 'Arrependimento (CDC 7 dias)' },
        ],
      },
      { name: 'motivo', label: 'Motivo', type: 'text', required: true, maxLength: 500, wide: true },
      { name: 'autorizacao_codigo', label: 'Código de autorização', type: 'text', maxLength: 60, list: false, readonly: true },
      { name: 'codigo_rastreamento', label: 'Rastreamento', type: 'text', maxLength: 60, search: true },
      { name: 'transportadora', label: 'Transportadora', type: 'text', maxLength: 80, list: false },
      { name: 'autorizada_em', label: 'Autorizada em', type: 'datetime', readonly: true, form: false, list: false },
      { name: 'autorizado_por', label: 'Autorizada por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'recebido_por', label: 'Recebida por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'criado_por', label: 'Solicitada por', type: 'ref', ref: 'usuarios', readonly: true, form: false, list: false },
      { name: 'documento_fiscal_id', label: 'Documento fiscal', type: 'ref', ref: 'documentos_fiscais', readonly: true, form: false, list: false },
      { name: 'recebida_em', label: 'Recebida em', type: 'datetime', readonly: true, form: false },
      { name: 'local_entrada', label: 'Armazém de entrada', type: 'text', maxLength: 60, list: false, readonly: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 2000, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  devolucao_itens: {
    key: 'devolucao_itens',
    empresa: true,
    internal: true,
    table: 'devolucao_itens',
    label: 'Itens da Devolução',
    singular: 'Item da devolução',
    labelFields: ['produto_id'],
    ops: READ_ONLY,
    fields: [
      { name: 'devolucao_id', label: 'Devolução', type: 'ref', ref: 'devolucoes' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'quantidade_solicitada', label: 'Solicitada', type: 'number' },
      { name: 'quantidade_recebida', label: 'Recebida', type: 'number' },
      { name: 'estado', label: 'Estado', type: 'select', options: [{ value: 'bom', label: 'Bom', tone: 'green' }, { value: 'avariado', label: 'Avariado', tone: 'red' }, { value: 'usado', label: 'Usado', tone: 'amber' }, { value: 'faltando_acessorio', label: 'Faltando acessório', tone: 'amber' }] },
      { name: 'devolucao_estoque', label: 'Entrou no estoque', type: 'boolean', readonly: true, form: false },
      // Rastreabilidade: qual item do pedido original está sendo devolvido.
      { name: 'item_venda_id', label: 'Item do pedido', type: 'ref', ref: 'itens_venda', readonly: true, form: false, list: false },
    ],
  },

  compra_recebimentos: {
    key: 'compra_recebimentos',
    empresa: true,
    table: 'compra_recebimentos',
    label: 'Recebimentos de Compra',
    singular: 'Recebimento',
    labelFields: ['id'],
    ops: { create: false, update: false, delete: false },
    notice: 'Cada recebimento parcial é uma linha. O estoque sobe exatamente pela quantidade recebida, nunca pela pedida.',
    fields: [
      { name: 'compra_id', label: 'Pedido de compra', type: 'ref', ref: 'compras', search: true },
      { name: 'data', label: 'Data', type: 'datetime' },
      { name: 'local', label: 'Armazém', type: 'text', maxLength: 60 },
      { name: 'documento', label: 'Chave de idempotência', type: 'text', maxLength: 60, list: false, form: false },
      { name: 'idempotency_key', label: 'Chave completa', type: 'text', maxLength: 160, readonly: true, list: false, form: false },
      { name: 'request_hash', label: 'Assinatura do comando', type: 'text', readonly: true, list: false, form: false },
      { name: 'total', label: 'Total (R$)', type: 'money', readonly: true },
      { name: 'usuario_id', label: 'Recebido por', type: 'ref', ref: 'usuarios' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'data', dir: 'desc' },
  },

  compra_recebimento_itens: {
    key: 'compra_recebimento_itens',
    empresa: true,
    internal: true,
    table: 'compra_recebimento_itens',
    label: 'Itens do Recebimento',
    singular: 'Item do recebimento',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'recebimento_id', label: 'Recebimento', type: 'ref', ref: 'compra_recebimentos' },
      { name: 'item_compra_id', label: 'Item da compra', type: 'ref', ref: 'itens_compra' },
      { name: 'quantidade', label: 'Quantidade', type: 'number' },
      { name: 'lote_id', label: 'Lote', type: 'ref', ref: 'lotes', list: false },
    ],
  },

  // ==========================================================================
  // DEVOLUÇÃO AO FORNECEDOR — SUPPLY CHAIN (migration 0105)
  //
  // Operação inversa do recebimento: devolve ao fornecedor mercadoria recibada
  // (avaria, divergência de qualidade, compra errada, recall). O documento tem
  // estados e trilha; o SALDO só muda na expedição, pela movimentação oficial
  // de SAÍDA. Nada é apagado (CANCELADA é estado).
  //
  // Escrita fora do CRUD genérico: criar/autorizar/expedir/encerrar/cancelar
  // passam por server/src/devolucaoFornecedor.ts, que valida o recebido e lança
  // a baixa na mesma transação. O CRUD aqui é leitura.
  // ==========================================================================
  devolucoes_fornecedor: {
    key: 'devolucoes_fornecedor',
    empresa: true,
    table: 'devolucoes_fornecedor',
    label: 'Devoluções ao fornecedor',
    singular: 'Devolução ao fornecedor',
    labelFields: ['numero'],
    detail: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice:
      'Solicitada → Autorizada → Expedida → Encerrada (ou Cancelada antes de expedir). A baixa de estoque acontece uma única vez, na expedição, pela movimentação oficial de saída.',
    fields: [
      { name: 'numero', label: 'Número', type: 'text', maxLength: 40, search: true },
      { name: 'compra_id', label: 'Pedido de compra', type: 'ref', ref: 'compras', required: true, search: true },
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        readonly: true,
        options: [
          { value: 'solicitada', label: 'Solicitada', tone: 'amber' },
          { value: 'autorizada', label: 'Autorizada', tone: 'blue' },
          { value: 'expedida', label: 'Expedida', tone: 'blue' },
          { value: 'encerrada', label: 'Encerrada', tone: 'green' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
      },
      { name: 'motivo', label: 'Motivo', type: 'text', required: true, maxLength: 500, wide: true },
      { name: 'local_origem_id', label: 'Local de origem', type: 'ref', ref: 'locais', search: true },
      { name: 'documento_origem', label: 'Documento de origem', type: 'text', maxLength: 120, list: false },
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', maxLength: 160, readonly: true, list: false, form: false },
      { name: 'solicitante_id', label: 'Solicitante', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'autorizador_id', label: 'Autorizador', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'solicitada_em', label: 'Solicitada em', type: 'datetime', readonly: true, list: false },
      { name: 'autorizada_em', label: 'Autorizada em', type: 'datetime', readonly: true, list: false },
      { name: 'expedida_em', label: 'Expedida em', type: 'datetime', readonly: true },
      { name: 'encerrada_em', label: 'Encerrada em', type: 'datetime', readonly: true, list: false },
      { name: 'cancelada_em', label: 'Cancelada em', type: 'datetime', readonly: true, list: false },
      { name: 'motivo_cancelamento', label: 'Motivo do cancelamento', type: 'text', readonly: true, list: false, wide: true },
      { name: 'observacoes', label: 'Observações', type: 'textarea', readonly: true, list: false, wide: true },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['status', 'compra_id', 'fornecedor_id'],
    uso: { recurso: 'devolucao_fornecedor_itens', campo: 'devolucao_id', singular: 'item', plural: 'itens' },
  },

  devolucao_fornecedor_itens: {
    key: 'devolucao_fornecedor_itens',
    empresa: true,
    internal: true,
    table: 'devolucao_fornecedor_itens',
    label: 'Itens da devolução ao fornecedor',
    singular: 'Item da devolução',
    labelFields: ['id'],
    ops: READ_ONLY,
    minPerfil: 'gerente',
    fields: [
      { name: 'devolucao_id', label: 'Devolução', type: 'ref', ref: 'devolucoes_fornecedor', required: true, search: true },
      { name: 'item_compra_id', label: 'Item da compra', type: 'ref', ref: 'itens_compra', required: true, search: true },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', search: true },
      { name: 'tamanho_id', label: 'Tamanho', type: 'ref', ref: 'tamanhos' },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos', list: false },
      { name: 'quantidade', label: 'Quantidade', type: 'number', required: true },
      { name: 'custo_unitario', label: 'Custo unitário (R$)', type: 'money', readonly: true },
      { name: 'lote_id', label: 'Lote', type: 'ref', ref: 'lotes', list: false },
      { name: 'estoque_baixado', label: 'Estoque baixado', type: 'boolean', readonly: true },
      { name: 'movimentacao_id', label: 'Movimentação', type: 'integer', readonly: true, list: false, form: false },
      { name: 'movimentacao_insumo_id', label: 'Movimentação de insumo', type: 'integer', readonly: true, list: false, form: false },
    ],
    filterFields: ['devolucao_id'],
    orderBy: { field: 'id', dir: 'asc' },
  },

  devolucao_fornecedor_eventos: {
    key: 'devolucao_fornecedor_eventos',
    empresa: true,
    internal: true,
    table: 'devolucao_fornecedor_eventos',
    label: 'Eventos da devolução ao fornecedor',
    singular: 'Evento',
    labelFields: ['status_novo'],
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Trilha imutável da devolução: cada mudança de estado com usuário, data e observação.',
    fields: [
      { name: 'devolucao_id', label: 'Devolução', type: 'ref', ref: 'devolucoes_fornecedor', required: true, search: true },
      { name: 'status_anterior', label: 'De', type: 'text' },
      { name: 'status_novo', label: 'Para', type: 'text', required: true, search: true },
      { name: 'usuario_id', label: 'Usuário', type: 'ref', ref: 'usuarios' },
      { name: 'observacao', label: 'Observação', type: 'text', maxLength: 300, wide: true },
      { name: 'criado_em', label: 'Quando', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
    filterFields: ['devolucao_id', 'status_novo'],
  },

  // ==========================================================================
  // E3 — COTAÇÃO DE COMPRA (fornecedor)
  //
  // Não confundir com `cotacao_decisoes`, que é do PORTAL DO CLIENTE (tem
  // `venda_id NOT NULL REFERENCES vendas(id)`): aquela registra a decisão do
  // cliente sobre uma cotação de venda. Estas quatro são de compra — vários
  // fornecedores orçando o mesmo carrinho e o comprador escolhendo por item.
  //
  // `status` e o pedido gerado são controlados pelo serviço
  // (server/src/cotacoesCompra.ts), não pelo CRUD genérico: decidir gera pedido
  // de compra e mexe em dinheiro, então não pode ser um PUT livre.
  // ==========================================================================
  cotacoes_compra: {
    key: 'cotacoes_compra',
    empresa: true,
    table: 'cotacoes_compra',
    label: 'Cotações de Compra',
    singular: 'Cotação de compra',
    labelFields: ['titulo'],
    ops: { create: true, update: true, delete: true },
    detail: true,
    notice:
      'Convite a fornecedores para orçar o mesmo carrinho. A decisão escolhe por item e gera o pedido de compra — uma vez gerado, não gera de novo.',
    fields: [
      { name: 'requisicao_estado', label: 'Requisição', type: 'text', readonly: true, form: false },
      { name: 'requisitada_por', label: 'Solicitante', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      { name: 'requisicao_aprovada_por', label: 'Aprovador', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      { name: 'requisicao_aprovada_em', label: 'Aprovada em', type: 'datetime', readonly: true, form: false },
      { name: 'titulo', label: 'Título', type: 'text', required: true, maxLength: 160, search: true },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'rascunho',
        readonly: true,
        options: [
          { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
          { value: 'cotando', label: 'Aguardando fornecedores', tone: 'amber' },
          { value: 'decidida', label: 'Decidida', tone: 'green' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
      },
      { name: 'criterio', label: 'Critério de escolha', type: 'select', options: [
        { value: 'menor_preco', label: 'Menor preço por item', tone: 'blue' },
        { value: 'menor_preco_total', label: 'Menor preço total (fornecedor único)', tone: 'blue' },
        { value: 'prazo', label: 'Melhor prazo', tone: 'amber' },
        { value: 'qualidade', label: 'Qualidade/parceria (decisão manual)', tone: 'slate' },
      ] },
      { name: 'prazo_validade', label: 'Validade das propostas', type: 'date' },
      { name: 'previsao_compra', label: 'Previsão de compra', type: 'date' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      { name: 'compra_id', label: 'Pedido gerado', type: 'ref', ref: 'compras', readonly: true, form: false },
      { name: 'decisao_hash', label: 'Identidade da decisão', type: 'text', readonly: true, form: false, list: false },
      { name: 'decidida_em', label: 'Decidida em', type: 'datetime', readonly: true, list: false },
      { name: 'decidida_por', label: 'Decidida por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  cotacao_compra_itens: {
    key: 'cotacao_compra_itens',
    empresa: true,
    internal: true,
    table: 'cotacao_compra_itens',
    label: 'Itens da Cotação',
    singular: 'Item da cotação',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'cotacao_id', label: 'Cotação', type: 'ref', ref: 'cotacoes_compra' },
      { name: 'insumo_id', label: 'Insumo', type: 'ref', ref: 'insumos' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'quantidade', label: 'Quantidade convertida', type: 'number', readonly: true },
      { name: 'unidade', label: 'Unidade de compra', type: 'text', maxLength: 20, readonly: true },
      { name: 'quantidade_original', label: 'Quantidade original', type: 'number', readonly: true },
      { name: 'unidade_original', label: 'Unidade original', type: 'text', readonly: true },
      { name: 'unidade_conversao_origem', label: 'Origem da conversão', type: 'text', readonly: true },
      { name: 'unidade_conversao_fator', label: 'Fator aplicado', type: 'number', readonly: true },
      { name: 'unidade_conversao_status', label: 'Status da conversão', type: 'text', readonly: true },
      { name: 'unidade_conversao_snapshot', label: 'Snapshot da conversão', type: 'json', readonly: true, list: false },
      { name: 'unidade_conversao_em', label: 'Conversão calculada em', type: 'datetime', readonly: true, list: false },
      { name: 'escolhido_fornecedor_id', label: 'Fornecedor escolhido', type: 'ref', ref: 'fornecedores' },
      { name: 'escolhido_preco', label: 'Preço escolhido (R$)', type: 'money' },
    ],
  },

  cotacao_compra_fornecedores: {
    key: 'cotacao_compra_fornecedores',
    empresa: true,
    internal: true,
    table: 'cotacao_compra_fornecedores',
    label: 'Fornecedores da Cotação',
    singular: 'Fornecedor da cotação',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'cotacao_id', label: 'Cotação', type: 'ref', ref: 'cotacoes_compra' },
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores' },
      { name: 'status', label: 'Situação', type: 'select', options: [
        { value: 'convidado', label: 'Convidado', tone: 'slate' },
        { value: 'cotado', label: 'Cotou', tone: 'green' },
        { value: 'recusado', label: 'Recusou', tone: 'red' },
      ] },
      { name: 'convidado_em', label: 'Convidado em', type: 'datetime' },
      { name: 'respondeu_em', label: 'Respondeu em', type: 'datetime', list: false },
      { name: 'prazo_entrega_dias', label: 'Prazo de entrega (dias)', type: 'integer' },
      { name: 'condicao_pagamento', label: 'Condição de pagamento', type: 'text', maxLength: 120 },
      { name: 'frete', label: 'Frete (R$)', type: 'money' },
      { name: 'validade_proposta', label: 'Validade da proposta', type: 'date', list: false },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false },
    ],
  },

  cotacao_compra_precos: {
    key: 'cotacao_compra_precos',
    empresa: true,
    internal: true,
    table: 'cotacao_compra_precos',
    label: 'Preços Cotados',
    singular: 'Preço cotado',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'convite_id', label: 'Convite', type: 'ref', ref: 'cotacao_compra_fornecedores' },
      { name: 'item_id', label: 'Item', type: 'ref', ref: 'cotacao_compra_itens' },
      { name: 'preco_unitario', label: 'Preço unitário (R$)', type: 'money' },
      { name: 'prazo_entrega_dias', label: 'Prazo (dias)', type: 'integer' },
      { name: 'disponivel', label: 'Tem disponibilidade', type: 'boolean' },
      { name: 'observacoes', label: 'Observações', type: 'text', maxLength: 500, list: false },
      ...auditFields,
    ],
  },

  // ------------------------------------------------------------------
  // IMPRESSÃO P0/P1 — fila persistente + agentes locais.
  //
  // Recursos INTERNOS de propósito: a fila tem máquina de estados própria
  // (QUEUED→CLAIMED→PRINTING→PRINTED/FAILED/CANCELLED), lease e hashes de
  // token — nada disso pode ser escrito pelo CRUD genérico. Toda leitura/
  // escrita passa pelos handlers de printJobs.ts / printAgents.ts, que
  // carimbam a empresa, validam o PrintIR e nunca devolvem os hashes.
  // Ver docs/IMPRESSAO-P0-P1.md e db/migrations/0037_print_p0_p1.sql.
  // ------------------------------------------------------------------
  print_jobs: {
    key: 'print_jobs',
    empresa: true,
    internal: true,
    table: 'print_jobs',
    label: 'Fila de impressão',
    singular: 'Job de impressão',
    labelFields: ['public_id'],
    ops: READ_ONLY,
    fields: [
      { name: 'public_id', label: 'ID público', type: 'text', readonly: true },
      { name: 'ir_version', label: 'Versão do PrintIR', type: 'integer', readonly: true },
      { name: 'doc_type', label: 'Tipo de documento', type: 'text', readonly: true },
      { name: 'source', label: 'Origem', type: 'text', readonly: true },
      { name: 'source_ref', label: 'Documento relacionado', type: 'text', readonly: true },
      { name: 'terminal', label: 'Terminal', type: 'text', readonly: true },
      { name: 'printer_name', label: 'Impressora', type: 'text', readonly: true },
      { name: 'printer_protocol', label: 'Protocolo', type: 'text', readonly: true },
      { name: 'copies', label: 'Cópias', type: 'integer', readonly: true },
      { name: 'priority', label: 'Prioridade', type: 'integer', readonly: true },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'QUEUED', label: 'Na fila', tone: 'slate' },
        { value: 'CLAIMED', label: 'Reservado', tone: 'amber' },
        { value: 'PRINTING', label: 'Imprimindo', tone: 'blue' },
        { value: 'PRINTED', label: 'Impresso', tone: 'green' },
        { value: 'FAILED', label: 'Falhou', tone: 'red' },
        { value: 'CANCELLED', label: 'Cancelado', tone: 'red' },
      ] },
      { name: 'payload', label: 'Conteúdo (PrintIR)', type: 'json', readonly: true, list: false, form: false },
      { name: 'metadata', label: 'Metadados', type: 'json', readonly: true, list: false, form: false },
      { name: 'idempotency_key', label: 'Chave de idempotência', type: 'text', readonly: true },
      { name: 'content_hash', label: 'Hash do conteúdo', type: 'text', readonly: true, list: false, form: false },
      { name: 'attempts', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'max_attempts', label: 'Máx. tentativas', type: 'integer', readonly: true },
      { name: 'claimed_by_agent_id', label: 'Agente', type: 'ref', ref: 'print_agents', readonly: true },
      { name: 'lease_token_hash', label: 'Hash do lease', type: 'text', readonly: true, list: false, form: false },
      { name: 'lease_expires_at', label: 'Lease expira em', type: 'datetime', readonly: true },
      { name: 'next_retry_at', label: 'Próxima tentativa em', type: 'datetime', readonly: true },
      { name: 'last_error_code', label: 'Último erro (código)', type: 'text', readonly: true },
      { name: 'last_error', label: 'Último erro', type: 'text', readonly: true },
      { name: 'permanent_error', label: 'Erro permanente', type: 'boolean', readonly: true },
      { name: 'reprint_of', label: 'Reimpressão de', type: 'text', readonly: true },
      { name: 'reprint_reason', label: 'Motivo da reimpressão', type: 'text', readonly: true },
      { name: 'requested_by', label: 'Solicitado por', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'claimed_at', label: 'Reservado em', type: 'datetime', readonly: true },
      { name: 'printing_at', label: 'Imprimindo em', type: 'datetime', readonly: true },
      { name: 'printed_at', label: 'Impresso em', type: 'datetime', readonly: true },
      { name: 'failed_at', label: 'Falhou em', type: 'datetime', readonly: true },
      { name: 'cancelled_at', label: 'Cancelado em', type: 'datetime', readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  print_agents: {
    key: 'print_agents',
    empresa: true,
    internal: true,
    table: 'print_agents',
    label: 'Agentes de impressão',
    singular: 'Agente de impressão',
    labelFields: ['nome'],
    ops: READ_ONLY,
    fields: [
      { name: 'machine_id', label: 'Machine ID', type: 'text', readonly: true },
      { name: 'nome', label: 'Nome', type: 'text', readonly: true },
      { name: 'terminal', label: 'Terminal', type: 'text', readonly: true },
      { name: 'token_hash', label: 'Hash do token', type: 'text', readonly: true, list: false, form: false },
      { name: 'token_prefix', label: 'Token', type: 'text', readonly: true },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'ativo', label: 'Ativo', tone: 'green' },
        { value: 'revogado', label: 'Revogado', tone: 'red' },
      ] },
      { name: 'agent_version', label: 'Versão do agente', type: 'text', readonly: true },
      { name: 'platform', label: 'Plataforma', type: 'text', readonly: true },
      { name: 'printers', label: 'Impressoras', type: 'json', readonly: true, list: false, form: false },
      { name: 'last_heartbeat_at', label: 'Último heartbeat', type: 'datetime', readonly: true },
      { name: 'last_ip', label: 'Último IP', type: 'text', readonly: true },
      { name: 'paired_by', label: 'Pareado por', type: 'ref', ref: 'usuarios', readonly: true },
      { name: 'revoked_at', label: 'Revogado em', type: 'datetime', readonly: true },
      { name: 'revoked_by', label: 'Revogado por', type: 'ref', ref: 'usuarios', readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  print_pairing_codes: {
    key: 'print_pairing_codes',
    empresa: true,
    internal: true,
    table: 'print_pairing_codes',
    label: 'Códigos de pareamento',
    singular: 'Código de pareamento',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'code_hash', label: 'Hash do código', type: 'text', readonly: true, list: false, form: false },
      { name: 'terminal', label: 'Terminal', type: 'text', readonly: true },
      { name: 'nome_sugerido', label: 'Nome sugerido', type: 'text', readonly: true },
      { name: 'expires_at', label: 'Expira em', type: 'datetime', readonly: true },
      { name: 'used_at', label: 'Usado em', type: 'datetime', readonly: true },
      { name: 'used_by_agent_id', label: 'Agente criado', type: 'ref', ref: 'print_agents', readonly: true },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  print_agent_nonces: {
    key: 'print_agent_nonces',
    empresa: true,
    internal: true,
    table: 'print_agent_nonces',
    label: 'Nonces de agentes',
    singular: 'Nonce',
    labelFields: ['id'],
    ops: READ_ONLY,
    fields: [
      { name: 'agent_id', label: 'Agente', type: 'ref', ref: 'print_agents', readonly: true },
      { name: 'nonce', label: 'Nonce', type: 'text', readonly: true },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'criado_em', dir: 'desc' },
  },

  print_terminals: {
    key: 'print_terminals',
    empresa: true,
    internal: true,
    table: 'print_terminals',
    label: 'Terminais de impressão',
    singular: 'Terminal de impressão',
    labelFields: ['codigo', 'nome'],
    ops: READ_ONLY,
    fields: [
      { name: 'codigo', label: 'Código do terminal', type: 'text', uniqueEmpresa: true, readonly: true },
      { name: 'nome', label: 'Nome', type: 'text', readonly: true },
      { name: 'agent_id', label: 'Agente vinculado', type: 'ref', ref: 'print_agents', readonly: true },
      { name: 'default_printer', label: 'Impressora padrão', type: 'text', readonly: true },
      { name: 'receipt_printer', label: 'Impressora de recibo', type: 'text', readonly: true },
      { name: 'receipt_protocol', label: 'Protocolo de recibo', type: 'select', readonly: true, options: [
        { value: 'escpos', label: 'ESC/POS (Térmica)' },
        { value: 'text', label: 'Texto puro' },
      ] },
      { name: 'receipt_width_cols', label: 'Colunas do cupom', type: 'integer', readonly: true },
      { name: 'label_printer', label: 'Impressora de etiquetas', type: 'text', readonly: true },
      { name: 'label_protocol', label: 'Protocolo de etiquetas', type: 'select', readonly: true, options: [
        { value: 'zpl', label: 'ZPL II (Zebra)' },
        { value: 'epl2', label: 'EPL2 (Elgin/Zebra)' },
        { value: 'a4', label: 'Folha A4 / Navegador' },
      ] },
      { name: 'document_printer', label: 'Impressora de documentos', type: 'text', readonly: true },
      { name: 'document_protocol', label: 'Protocolo de documentos', type: 'select', readonly: true, options: [
        { value: 'pdf', label: 'PDF / Contingência' },
        { value: 'escpos', label: 'ESC/POS (Térmica)' },
        { value: 'text', label: 'Texto puro' },
      ] },
      { name: 'fallback_mode', label: 'Contingência', type: 'select', readonly: true, options: [
        { value: 'browser_pdf', label: 'PDF no navegador' },
        { value: 'browser_html', label: 'HTML no navegador' },
        { value: 'queue_only', label: 'Somente fila' },
        { value: 'none', label: 'Desativado' },
      ] },
      { name: 'auto_print_pdv', label: 'Imprimir cupom automático no PDV', type: 'boolean', readonly: true },
      { name: 'allow_operator_reprint', label: 'Permitir reimpressão por operador', type: 'boolean', readonly: true },
      { name: 'copies_recibo', label: 'Cópias de recibo', type: 'integer', readonly: true },
      { name: 'copies_documento', label: 'Cópias de documento', type: 'integer', readonly: true },
      { name: 'ativo', label: 'Ativo', type: 'boolean', readonly: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true },
      ...auditFields,
    ],
    orderBy: { field: 'codigo', dir: 'asc' },
  },

  // ==========================================================================
  // MA-02 · TERRITÓRIOS
  //
  // Domínio PRÓPRIO (não é `representantes.regiao`, que continua intocado).
  // Hierarquia livre por `territorio_pai_id`; `nivel` é DERIVADO do pai no
  // banco (trigger 0041) e replicado na validação de serviço para o modo
  // memória. Ciclo, pai de outra empresa e pai inexistente são 409/400.
  // ==========================================================================
  territorios: {
    key: 'territorios',
    empresa: true,
    table: 'territorios',
    label: 'Territórios',
    singular: 'Território',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'O território organiza a operação comercial (Brasil → Estado → Região → Cidade → Zona, ou recortes não geográficos como Comercial, Digital, Key Account). Um território em uso NÃO é excluído — é DESATIVADO: a carteira, as metas e o histórico continuam apontando para ele.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, section: 'Identificação' },
      { name: 'codigo', label: 'Código', type: 'text', search: true, maxLength: 30, section: 'Identificação', hint: 'Único por empresa (índice uq_territorios_empresa_codigo).' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'comercial',
        options: [
          { value: 'pais', label: 'País', tone: 'blue' },
          { value: 'estado', label: 'Estado', tone: 'blue' },
          { value: 'regiao', label: 'Região', tone: 'blue' },
          { value: 'cidade', label: 'Cidade', tone: 'blue' },
          { value: 'zona', label: 'Zona', tone: 'blue' },
          { value: 'comercial', label: 'Comercial', tone: 'green' },
          { value: 'digital', label: 'Digital', tone: 'green' },
          { value: 'key_account', label: 'Key Account', tone: 'green' },
          { value: 'especial', label: 'Especial', tone: 'amber' },
          { value: 'canal', label: 'Canal', tone: 'amber' },
        ],
      },
      { name: 'territorio_pai_id', label: 'Território pai', type: 'ref', ref: 'territorios', section: 'Hierarquia', hint: 'Vazio = território raiz. O pai precisa ser da mesma empresa e não pode criar ciclo.' },
      { name: 'nivel', label: 'Nível', type: 'integer', readonly: true, list: false, section: 'Hierarquia', hint: 'Calculado pelo servidor a partir do pai (raiz = 1).' },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'representantes', section: 'Hierarquia' },
      { name: 'uf', label: 'UF', type: 'uf', maxLength: 2, section: 'Geografia' },
      { name: 'cidade', label: 'Cidade', type: 'text', maxLength: 80, search: true, section: 'Geografia' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'inativo', label: 'Inativo', tone: 'slate' },
        ],
      },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true, section: 'Detalhes' },
      { name: 'uso_vinculado', label: 'Utilização', type: 'integer', readonly: true, virtual: true, list: true, form: false },
      ...auditFields,
    ],
    filterFields: ['tipo', 'status', 'uf', 'responsavel_id', 'territorio_pai_id'],
    quickFilters: [
      { field: 'status', label: 'Situação', options: [{ value: '', label: 'Todas' }, { value: 'ativo', label: 'Ativos' }, { value: 'inativo', label: 'Inativos' }] },
    ],
    orderBy: { field: 'nivel', dir: 'asc' },
  },

  // ==========================================================================
  // MA-06 · EQUIPES COMERCIAIS E HIERARQUIA
  // ==========================================================================
  equipes_comerciais: {
    key: 'equipes_comerciais',
    empresa: true,
    table: 'equipes_comerciais',
    label: 'Equipes comerciais',
    singular: 'Equipe',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'A equipe é ESTRUTURA organizacional: líder, membros e território. O cadastro de representantes não guarda equipe — a composição vive em "Membros de equipe", com vigência, para que a saída de alguém não reescreva o histórico.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, section: 'Identificação' },
      { name: 'codigo', label: 'Código', type: 'text', search: true, maxLength: 30, section: 'Identificação' },
      { name: 'lider_id', label: 'Líder', type: 'ref', ref: 'representantes', section: 'Estrutura' },
      { name: 'territorio_id', label: 'Território', type: 'ref', ref: 'territorios', section: 'Estrutura' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativa', tone: 'green' },
          { value: 'inativo', label: 'Inativa', tone: 'slate' },
        ],
      },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true, section: 'Detalhes' },
      { name: 'uso_vinculado', label: 'Utilização', type: 'integer', readonly: true, virtual: true, list: true, form: false },
      ...auditFields,
    ],
    filterFields: ['status', 'lider_id', 'territorio_id'],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  equipe_membros: {
    key: 'equipe_membros',
    empresa: true,
    table: 'equipe_membros',
    label: 'Membros de equipe',
    singular: 'Membro',
    labelFields: ['representante_id'],
    ops: ALL_OPS,
    notice:
      'Composição da equipe com VIGÊNCIA. Encerrar (saída/status inativo) preserva o período; nada é apagado. A soma das participações ativas de uma equipe não passa de 100%.',
    fields: [
      { name: 'equipe_id', label: 'Equipe', type: 'ref', ref: 'equipes_comerciais', required: true, section: 'Vínculo' },
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', required: true, section: 'Vínculo' },
      {
        name: 'papel',
        label: 'Papel',
        type: 'select',
        default: 'membro',
        options: [
          { value: 'membro', label: 'Membro', tone: 'slate' },
          { value: 'lider', label: 'Líder', tone: 'blue' },
          { value: 'supervisor', label: 'Supervisor', tone: 'amber' },
        ],
        section: 'Vínculo',
      },
      { name: 'participacao_pct', label: 'Participação (%)', type: 'percent', min: 0.01, max: 100, default: 100, section: 'Vínculo' },
      { name: 'entrada', label: 'Entrada', type: 'date', section: 'Vigência' },
      { name: 'saida', label: 'Saída', type: 'date', section: 'Vigência' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'inativo', label: 'Inativo', tone: 'slate' },
        ],
        section: 'Vigência',
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['equipe_id', 'representante_id', 'papel', 'status'],
    orderBy: { field: 'equipe_id', dir: 'asc' },
  },

  representante_hierarquia: {
    key: 'representante_hierarquia',
    empresa: true,
    table: 'representante_hierarquia',
    label: 'Hierarquia comercial',
    singular: 'Vínculo hierárquico',
    labelFields: ['supervisor_id'],
    ops: ALL_OPS,
    notice:
      'Diretor → Gerente → Supervisor → Representante. Cada representante tem no máximo UM supervisor ativo e ciclo é recusado. Encerrar o vínculo (fim/status) preserva o histórico.',
    fields: [
      { name: 'supervisor_id', label: 'Supervisor', type: 'ref', ref: 'representantes', required: true, section: 'Vínculo' },
      { name: 'subordinado_id', label: 'Subordinado', type: 'ref', ref: 'representantes', required: true, section: 'Vínculo' },
      {
        name: 'nivel',
        label: 'Nível',
        type: 'select',
        default: 'supervisor',
        options: [
          { value: 'diretor', label: 'Diretor', tone: 'amber' },
          { value: 'gerente', label: 'Gerente', tone: 'blue' },
          { value: 'supervisor', label: 'Supervisor', tone: 'green' },
          { value: 'coordenador', label: 'Coordenador', tone: 'slate' },
        ],
        section: 'Vínculo',
      },
      { name: 'inicio', label: 'Início', type: 'date', section: 'Vigência' },
      { name: 'fim', label: 'Fim', type: 'date', section: 'Vigência' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'inativo', label: 'Inativo', tone: 'slate' },
        ],
        section: 'Vigência',
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['supervisor_id', 'subordinado_id', 'nivel', 'status'],
    orderBy: { field: 'supervisor_id', dir: 'asc' },
  },

  // ==========================================================================
  // MA-03 · CARTEIRA TEMPORAL (representante × cliente)
  //
  // A chave `representante_cliente` é o nome da tabela. Trocar o representante
  // de um cliente ENCERRA a vigência anterior (o serviço faz isso na mesma
  // transação) — nunca sobrescreve. `clientes.representante_id` segue intocado.
  // ==========================================================================
  representante_cliente: {
    key: 'representante_cliente',
    empresa: true,
    // A06-14: o representante só lê os vínculos da própria carteira.
    escopo: 'representante_id',
    table: 'representante_cliente',
    label: 'Carteira de clientes',
    singular: 'Vínculo de carteira',
    labelFields: ['cliente_id'],
    ops: ALL_OPS,
    notice:
      'A carteira é TEMPORAL: cada linha vale de `inicio` até `fim`. Ao registrar um novo vínculo aberto para o mesmo cliente, o anterior é ENCERRADO automaticamente (fim = véspera do novo início) — o histórico nunca é reescrito. Sobreposição de vigência é recusada com 409.',
    fields: [
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', required: true, section: 'Vínculo' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, section: 'Vínculo' },
      { name: 'territorio_id', label: 'Território', type: 'ref', ref: 'territorios', section: 'Vínculo' },
      { name: 'inicio', label: 'Início', type: 'date', section: 'Vigência' },
      { name: 'fim', label: 'Fim', type: 'date', section: 'Vigência', hint: 'Vazio = carteira aberta (vigente).' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'encerrado', label: 'Encerrado', tone: 'slate' },
          { value: 'cancelado', label: 'Cancelado', tone: 'red' },
        ],
        section: 'Vigência',
      },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', min: 1, max: 9, default: 1, section: 'Comercial' },
      { name: 'participacao_pct', label: 'Participação (%)', type: 'percent', min: 0.01, max: 100, default: 100, section: 'Comercial', hint: 'Carteira compartilhada: dois representantes no mesmo cliente somam 100%.' },
      { name: 'observacao', label: 'Observação', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['representante_id', 'cliente_id', 'territorio_id', 'status'],
    quickFilters: [
      { field: 'status', label: 'Situação', options: [{ value: '', label: 'Todas' }, { value: 'ativo', label: 'Ativas' }, { value: 'encerrado', label: 'Encerradas' }] },
    ],
    orderBy: { field: 'inicio', dir: 'desc' },
  },

  // ==========================================================================
  // MA-04 · METAS — o REALIZADO nunca é coluna: é derivado das vendas.
  // ==========================================================================
  metas: {
    key: 'metas',
    empresa: true,
    // A06-14: o representante só lê as metas da própria carteira.
    escopo: 'representante_id',
    table: 'metas',
    label: 'Metas',
    singular: 'Meta',
    labelFields: ['nome'],
    ops: ALL_OPS,
    notice:
      'O REALIZADO não é digitado nem armazenado: é sempre apurado das vendas faturadas no período (GET /api/comercial/metas/:id/acompanhamento). Variação e % de atingimento são calculados pelo servidor — nenhum número "manual".',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', search: true, maxLength: 120, section: 'Identificação' },
      {
        name: 'alvo_tipo',
        label: 'Alvo',
        type: 'select',
        required: true,
        default: 'representante',
        options: [
          { value: 'representante', label: 'Representante', tone: 'blue' },
          { value: 'equipe', label: 'Equipe', tone: 'green' },
          { value: 'territorio', label: 'Território', tone: 'amber' },
          { value: 'empresa', label: 'Empresa', tone: 'slate' },
        ],
        section: 'Alvo',
      },
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', section: 'Alvo' },
      { name: 'equipe_id', label: 'Equipe', type: 'ref', ref: 'equipes_comerciais', section: 'Alvo' },
      { name: 'territorio_id', label: 'Território', type: 'ref', ref: 'territorios', section: 'Alvo' },
      {
        name: 'metrica',
        label: 'Métrica',
        type: 'select',
        required: true,
        default: 'faturamento',
        options: [
          { value: 'faturamento', label: 'Faturamento (R$)', tone: 'green' },
          { value: 'quantidade', label: 'Quantidade de peças', tone: 'blue' },
          { value: 'margem', label: 'Margem (R$)', tone: 'amber' },
          { value: 'pedidos', label: 'Pedidos', tone: 'slate' },
          { value: 'clientes', label: 'Clientes atendidos', tone: 'slate' },
        ],
        section: 'Métrica',
      },
      {
        name: 'recorte_tipo',
        label: 'Recorte',
        type: 'select',
        default: 'todos',
        options: [
          { value: 'todos', label: 'Todos', tone: 'slate' },
          { value: 'produto', label: 'Produto', tone: 'blue' },
          { value: 'categoria', label: 'Categoria', tone: 'blue' },
          { value: 'colecao', label: 'Coleção', tone: 'blue' },
        ],
        section: 'Métrica',
      },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', list: false, section: 'Métrica' },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias', list: false, section: 'Métrica' },
      { name: 'colecao_id', label: 'Coleção', type: 'ref', ref: 'colecoes', list: false, section: 'Métrica' },
      { name: 'periodo_inicio', label: 'Início do período', type: 'date', required: true, section: 'Período' },
      { name: 'periodo_fim', label: 'Fim do período', type: 'date', required: true, section: 'Período' },
      {
        name: 'granularidade',
        label: 'Granularidade',
        type: 'select',
        default: 'mensal',
        options: [
          { value: 'mensal', label: 'Mensal', tone: 'blue' },
          { value: 'trimestral', label: 'Trimestral', tone: 'blue' },
          { value: 'anual', label: 'Anual', tone: 'blue' },
        ],
        section: 'Período',
      },
      {
        name: 'distribuicao',
        label: 'Distribuição',
        type: 'select',
        default: 'linear',
        options: [
          { value: 'linear', label: 'Linear (proporcional aos dias)', tone: 'slate' },
          { value: 'unica', label: 'Meta única do período', tone: 'slate' },
        ],
        section: 'Período',
      },
      { name: 'valor_meta', label: 'Meta (R$)', type: 'money', min: 0, section: 'Meta' },
      { name: 'quantidade_meta', label: 'Meta (quantidade)', type: 'number', min: 0, section: 'Meta' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativa',
        options: [
          { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
          { value: 'ativa', label: 'Ativa', tone: 'green' },
          { value: 'encerrada', label: 'Encerrada', tone: 'blue' },
          { value: 'cancelada', label: 'Cancelada', tone: 'red' },
        ],
        section: 'Meta',
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['alvo_tipo', 'metrica', 'recorte_tipo', 'status', 'representante_id', 'equipe_id', 'territorio_id'],
    quickFilters: [
      { field: 'status', label: 'Situação', options: [{ value: '', label: 'Todas' }, { value: 'ativa', label: 'Ativas' }, { value: 'encerrada', label: 'Encerradas' }] },
    ],
    orderBy: { field: 'periodo_inicio', dir: 'desc' },
  },

  // ==========================================================================
  // MA-05 · MOTOR DE COMISSÃO — plano + regras
  // ==========================================================================
  planos_comissao: {
    key: 'planos_comissao',
    empresa: true,
    table: 'planos_comissao',
    label: 'Planos de comissão',
    singular: 'Plano de comissão',
    labelFields: ['nome'],
    ops: ALL_OPS,
    // Parâmetro FINANCEIRO: define quanto cada representante recebe. Leitura e
    // escrita exigem gerente+ (mesma alçada do módulo de comissões).
    minPerfil: 'gerente',
    notice:
      'O plano define a política (vigência, base de cálculo, momento de efetivação). Sem plano ativo com regra aplicável, o ERP continua usando `representantes.comissao_pct` — nada muda para quem já opera.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, section: 'Identificação' },
      { name: 'vigencia_inicio', label: 'Início da vigência', type: 'date', section: 'Vigência' },
      { name: 'vigencia_fim', label: 'Fim da vigência', type: 'date', section: 'Vigência' },
      {
        name: 'base_calculo',
        label: 'Base de cálculo',
        type: 'select',
        default: 'faturamento',
        options: [
          { value: 'faturamento', label: 'Faturamento bruto', tone: 'green' },
          { value: 'liquido', label: 'Líquido (com desconto)', tone: 'blue' },
          { value: 'margem', label: 'Margem', tone: 'amber' },
        ],
        section: 'Cálculo',
      },
      {
        name: 'momento_efetivacao',
        label: 'Efetivação',
        type: 'select',
        default: 'recebimento',
        options: [
          { value: 'recebimento', label: 'No recebimento', tone: 'green' },
          { value: 'faturamento', label: 'No faturamento', tone: 'blue' },
        ],
        section: 'Cálculo',
      },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, min: 0, max: 99, section: 'Cálculo', hint: 'Maior prioridade vence quando mais de um plano está vigente.' },
      { name: 'padrao', label: 'Plano padrão', type: 'boolean', section: 'Cálculo', hint: 'Um plano padrão ativo por empresa (índice uq_planos_comissao_padrao).' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativo',
        options: [
          { value: 'ativo', label: 'Ativo', tone: 'green' },
          { value: 'inativo', label: 'Inativo', tone: 'slate' },
        ],
      },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['status', 'base_calculo', 'momento_efetivacao', 'padrao'],
    orderBy: { field: 'nome', dir: 'asc' },
  },

  regras_comissao: {
    key: 'regras_comissao',
    empresa: true,
    table: 'regras_comissao',
    label: 'Regras de comissão',
    singular: 'Regra de comissão',
    labelFields: ['escopo'],
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice:
      'A regra vale dentro de um plano e tem ESCOPO (geral, representante, equipe, território, cliente, coleção, categoria, produto). Resolução: escopo mais específico → prioridade → vigência mais recente → id. Empate nunca é resolvido por ordem de execução.',
    fields: [
      { name: 'plano_id', label: 'Plano', type: 'ref', ref: 'planos_comissao', required: true, section: 'Plano' },
      {
        name: 'escopo',
        label: 'Escopo',
        type: 'select',
        required: true,
        default: 'geral',
        options: [
          { value: 'geral', label: 'Geral (todos)', tone: 'slate' },
          { value: 'representante', label: 'Representante', tone: 'blue' },
          { value: 'equipe', label: 'Equipe', tone: 'green' },
          { value: 'territorio', label: 'Território', tone: 'amber' },
          { value: 'cliente', label: 'Cliente', tone: 'blue' },
          { value: 'colecao', label: 'Coleção', tone: 'blue' },
          { value: 'categoria', label: 'Categoria', tone: 'blue' },
          { value: 'produto', label: 'Produto', tone: 'amber' },
        ],
        section: 'Escopo',
      },
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', list: false, section: 'Escopo' },
      { name: 'equipe_id', label: 'Equipe', type: 'ref', ref: 'equipes_comerciais', list: false, section: 'Escopo' },
      { name: 'territorio_id', label: 'Território', type: 'ref', ref: 'territorios', list: false, section: 'Escopo' },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', list: false, section: 'Escopo' },
      { name: 'colecao_id', label: 'Coleção', type: 'ref', ref: 'colecoes', list: false, section: 'Escopo' },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias', list: false, section: 'Escopo' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', list: false, section: 'Escopo' },
      {
        name: 'tipo_valor',
        label: 'Tipo de valor',
        type: 'select',
        required: true,
        default: 'percentual',
        options: [
          { value: 'percentual', label: 'Percentual (%)', tone: 'green' },
          { value: 'fixo', label: 'Valor fixo (R$ por venda)', tone: 'blue' },
        ],
        section: 'Cálculo',
      },
      { name: 'valor', label: 'Valor', type: 'number', min: 0, required: true, section: 'Cálculo' },
      {
        name: 'base',
        label: 'Base',
        type: 'select',
        required: true,
        default: 'bruto',
        options: [
          { value: 'bruto', label: 'Bruto', tone: 'green' },
          { value: 'liquido', label: 'Líquido', tone: 'blue' },
          { value: 'margem', label: 'Margem', tone: 'amber' },
        ],
        section: 'Cálculo',
      },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, min: 0, max: 99, section: 'Cálculo' },
      { name: 'vigencia_inicio', label: 'Início da vigência', type: 'date', section: 'Vigência' },
      { name: 'vigencia_fim', label: 'Fim da vigência', type: 'date', section: 'Vigência' },
      {
        name: 'status',
        label: 'Situação',
        type: 'select',
        default: 'ativa',
        options: [
          { value: 'ativa', label: 'Ativa', tone: 'green' },
          { value: 'inativa', label: 'Inativa', tone: 'slate' },
        ],
        section: 'Vigência',
      },
      { name: 'observacoes', label: 'Observações', type: 'textarea', maxLength: 500, list: false, wide: true },
      ...auditFields,
    ],
    filterFields: ['plano_id', 'escopo', 'status', 'tipo_valor'],
    orderBy: { field: 'plano_id', dir: 'asc' },
  },

  // ==========================================================================
  // MA-07 · ATRIBUIÇÃO COMERCIAL — participação NÃO é comissão.
  // ==========================================================================
  venda_atribuicao: {
    key: 'venda_atribuicao',
    empresa: true,
    // A06-14: o representante só lê as atribuições em que participa.
    escopo: 'representante_id',
    table: 'venda_atribuicao',
    label: 'Atribuição comercial',
    singular: 'Atribuição',
    labelFields: ['venda_id'],
    ops: ALL_OPS,
    notice:
      'Contribuição comercial por venda: quem participou e com qual percentual. NÃO é comissão — o valor financeiro é apurado pelo motor (planos de comissão). A soma das participações de uma venda não passa de 100%.',
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', required: true, section: 'Vínculo' },
      { name: 'representante_id', label: 'Representante', type: 'ref', ref: 'representantes', required: true, section: 'Vínculo' },
      { name: 'equipe_id', label: 'Equipe', type: 'ref', ref: 'equipes_comerciais', section: 'Vínculo' },
      { name: 'territorio_id', label: 'Território', type: 'ref', ref: 'territorios', section: 'Vínculo' },
      {
        name: 'papel',
        label: 'Papel',
        type: 'select',
        default: 'principal',
        options: [
          { value: 'principal', label: 'Principal', tone: 'green' },
          { value: 'secundario', label: 'Secundário', tone: 'slate' },
        ],
        section: 'Participação',
      },
      { name: 'participacao_pct', label: 'Participação (%)', type: 'percent', min: 0.01, max: 100, default: 100, section: 'Participação' },
      {
        name: 'origem',
        label: 'Origem',
        type: 'select',
        default: 'manual',
        options: [
          { value: 'manual', label: 'Manual', tone: 'slate' },
          { value: 'carteira', label: 'Carteira', tone: 'blue' },
          { value: 'equipe', label: 'Equipe', tone: 'green' },
          { value: 'importacao', label: 'Importação', tone: 'amber' },
        ],
        section: 'Participação',
      },
      ...auditFields,
    ],
    filterFields: ['venda_id', 'representante_id', 'equipe_id', 'territorio_id', 'papel'],
    orderBy: { field: 'venda_id', dir: 'desc' },
  },

  // ==========================================================================
  // BROBOND COMMERCE OS (migration 0068) — catálogo multicanal, publicação,
  // pedidos omnichannel, fila/outbox, promoções e rastreio.
  //
  // As telas do Commerce usam endpoints próprios (/api/commerce/* (e o checkout interno /api/commerce/checkout/*))
  // com as REGRAS do domínio (fila, idempotência, conversão); o recurso aqui
  // declara a FORMA da tabela, o RBAC (checkAccess) e o dono por capacidade.
  // Nenhum destes recursos cria um motor paralelo de estoque/vendas/pagamento.
  // ==========================================================================
  commerce_configuracoes: {
    key: 'commerce_configuracoes',
    empresa: true,
    table: 'commerce_configuracoes',
    label: 'Configuração da loja',
    singular: 'Configuração',
    labelFields: ['loja_nome'],
    minPerfil: 'gerente',
    ops: { create: true, update: true, delete: false },
    notice:
      'Configuração da loja própria: frete (FreightProvider: nenhum/retirada/manual), dono do checkout e expiração do carrinho. Sem frete configurado a cotação responde "Frete não configurado" — nunca um valor inventado.',
    fields: [
      { name: 'loja_nome', label: 'Nome da loja', type: 'text', maxLength: 120, hint: 'Exibido no cabeçalho da vitrine /loja.' },
      { name: 'loja_descricao', label: 'Descrição', type: 'textarea', maxLength: 500, list: false, wide: true },
      {
        name: 'frete_provedor',
        label: 'Frete',
        type: 'select',
        required: true,
        default: 'nenhum',
        options: [
          { value: 'nenhum', label: 'Não configurado', tone: 'slate' },
          { value: 'retirada', label: 'Retirada na loja (grátis)', tone: 'green' },
          { value: 'manual', label: 'Tabela manual (CIF)', tone: 'blue' },
        ],
        hint: '"Não configurado" deixa a cotação indisponível com a mensagem "Frete não configurado".',
      },
      { name: 'frete_valor', label: 'Valor do frete (R$)', type: 'money', min: 0, default: 0, hint: 'Usa quando o provedor é tabela manual.' },
      { name: 'frete_gratis_acima', label: 'Frete grátis acima de (R$)', type: 'money', min: 0, list: false, hint: 'Vazio = sem valor de isenção.' },
      { name: 'frete_prazo_dias', label: 'Prazo (dias corridos)', type: 'integer', min: 0, max: 120, list: false },
      {
        name: 'checkout_usuario_id',
        label: 'Responsável pelo checkout',
        type: 'ref',
        ref: 'usuarios',
        list: false,
        hint: 'Usuário dono das linhas `sales` criadas pela vitrine (o checkout público não tem sessão). Vazio = resolve um admin ativo da empresa; sem nenhum, o checkout recusa com instrução clara.',
      },
      { name: 'checkout_expira_minutos', label: 'Expira carrinho em (min)', type: 'integer', min: 5, max: 1440, default: 60, list: false },
      ...auditFields,
    ],
    filterFields: ['frete_provedor'],
    orderBy: { field: 'id', dir: 'asc' },
  },

  commerce_produtos: {
    key: 'commerce_produtos',
    empresa: true,
    table: 'commerce_produtos',
    label: 'Produtos commerce',
    singular: 'Produto commerce',
    labelFields: ['slug'],
    // Leitura aberta (operário precisa ver a vitrine); escrita é gerente e
    // acontece pelos endpoints /api/commerce/produtos (enfileira publicação).
    ops: { create: false, update: false, delete: false },
    minPerfilEscrita: 'gerente',
    notice:
      'Projeção do produto na vitrine própria (slug público, resumo, ordem). Conteúdo longo e destaque continuam em `produtos` — a publicação por canal vive em commerce_publicacoes.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'slug', label: 'Slug público', type: 'text', uniqueEmpresa: true, readonly: true, search: true, hint: 'URL /loja/produto/<slug> — gerado no cadastro e editável por endpoint.' },
      { name: 'resumo', label: 'Resumo', type: 'textarea', maxLength: 300, list: false, wide: true },
      { name: 'ordem', label: 'Ordem na vitrine', type: 'integer', default: 0, min: 0, max: 9999 },
      {
        name: 'canal_metadados',
        label: 'Metadados por canal',
        type: 'json',
        list: false,
        form: false, // json sem renderizador de form no cliente (regra do contrato)
        wide: true,
        hint: 'Ex.: {"ml_category_id": "MLB123456"} — categoria exigida pelo Mercado Livre; sem ela a publicação responde erro real, nunca sucesso falso.',
      },
      ...auditFields,
    ],
    filterFields: ['produto_id'],
    orderBy: { field: 'ordem', dir: 'asc' },
  },

  commerce_precos: {
    key: 'commerce_precos',
    empresa: true,
    table: 'commerce_precos',
    label: 'Preços por canal',
    singular: 'Preço por canal',
    labelFields: ['produto_id', 'canal'],
    ops: { create: false, update: false, delete: false },
    minPerfilEscrita: 'gerente',
    notice:
      'Preço por canal com vigência opcional, por cima da base `produtos.preco_venda`. Sem linha vigente, vale o preço de tabela. Editado dentro da página do produto commerce.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      {
        name: 'canal',
        label: 'Canal',
        type: 'select',
        required: true,
        options: [
          { value: 'BROBOND', label: 'Loja própria (BROBOND)', tone: 'green' },
          { value: 'MERCADOLIVRE', label: 'Mercado Livre', tone: 'amber' },
          { value: 'NUVEMSHOP', label: 'Nuvemshop', tone: 'blue' },
          { value: 'WOOCOMMERCE', label: 'WooCommerce', tone: 'blue' },
          { value: 'INSTAGRAM_SHOPPING', label: 'Instagram Shopping', tone: 'slate' },
        ],
      },
      { name: 'preco', label: 'Preço (R$)', type: 'money', required: true, min: 0 },
      { name: 'preco_promo', label: 'Preço promocional (R$)', type: 'money', min: 0, list: true, hint: 'Vazio = sem promoção de canal. Vigente só quando menor que o preço normal.' },
      { name: 'vigencia_inicio', label: 'Início da vigência', type: 'date', list: false },
      { name: 'vigencia_fim', label: 'Fim da vigência', type: 'date', list: false },
      {
        name: 'store_key',
        label: 'Loja (WooCommerce)',
        type: 'select',
        list: false,
        hint: 'Escopo do override na WooCommerce: RETAIL (varejo) ou WHOLESALE (atacado). Vazio = sem loja (comportamento legado).',
        options: [
          { value: 'RETAIL', label: 'Varejo (RETAIL)', tone: 'blue' },
          { value: 'WHOLESALE', label: 'Atacado (WHOLESALE)', tone: 'amber' },
        ],
      },
      ...auditFields,
    ],
    filterFields: ['produto_id', 'canal', 'store_key'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_publicacoes: {
    key: 'commerce_publicacoes',
    empresa: true,
    table: 'commerce_publicacoes',
    label: 'Fila de publicação',
    singular: 'Publicação',
    labelFields: ['produto_id', 'canal'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    notice:
      'Fila DRAFT → QUEUED → PUBLISHING → PUBLISHED/ERROR por (empresa, produto, canal, versão). PUBLISHED exige confirmação da API externa (ou da própria vitrine no BROBOND) — nunca é marcado sem ela.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      {
        name: 'canal',
        label: 'Canal',
        type: 'select',
        required: true,
        options: [
          { value: 'BROBOND', label: 'Loja própria (BROBOND)', tone: 'green' },
          { value: 'MERCADOLIVRE', label: 'Mercado Livre', tone: 'amber' },
          { value: 'NUVEMSHOP', label: 'Nuvemshop', tone: 'blue' },
          { value: 'WOOCOMMERCE', label: 'WooCommerce', tone: 'blue' },
          { value: 'INSTAGRAM_SHOPPING', label: 'Instagram Shopping', tone: 'slate' },
        ],
      },
      { name: 'versao', label: 'Versão', type: 'integer', readonly: true, hint: 'Idempotência: empresa + produto + canal + versão.' },
      {
        name: 'estado',
        label: 'Estado',
        type: 'select',
        readonly: true,
        options: [
          { value: 'DRAFT', label: 'Rascunho', tone: 'slate' },
          { value: 'READY', label: 'Pronta', tone: 'blue' },
          { value: 'QUEUED', label: 'Na fila', tone: 'blue' },
          { value: 'PUBLISHING', label: 'Publicando', tone: 'amber' },
          { value: 'PUBLISHED', label: 'Publicada', tone: 'green' },
          { value: 'UPDATE_QUEUED', label: 'Atualização na fila', tone: 'amber' },
          { value: 'ERROR', label: 'Erro', tone: 'red' },
          { value: 'REJECTED', label: 'Não suportada', tone: 'red' },
          { value: 'UNPUBLISHED', label: 'Despublicada', tone: 'slate' },
        ],
      },
      { name: 'payload', label: 'Payload', type: 'json', readonly: true, list: false, form: false },
      { name: 'payload_hash', label: 'Hash do payload', type: 'text', readonly: true, list: false, form: false },
      { name: 'store_key', label: 'Loja', type: 'text', readonly: true, hint: 'RETAIL/WHOLESALE no modo multi-loja; vazio no fluxo single-store legado.' },
      { name: 'external_id', label: 'ID externo', type: 'text', readonly: true, hint: 'Item publicado no canal (ou slug na vitrine própria).' },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'ultimo_erro', label: 'Último erro', type: 'textarea', readonly: true, wide: true, list: true },
      { name: 'proxima_tentativa_em', label: 'Próxima tentativa', type: 'datetime', readonly: true },
      { name: 'publicado_em', label: 'Publicado em', type: 'datetime', readonly: true },
      { name: 'criado_por', label: 'Solicitado por', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      ...auditFields,
    ],
    filterFields: ['produto_id', 'canal', 'estado'],
    quickFilters: [
      {
        field: 'estado',
        label: 'Estado',
        options: [
          { value: '', label: 'Todas' },
          { value: 'QUEUED', label: 'Na fila' },
          { value: 'PUBLISHED', label: 'Publicadas' },
          { value: 'ERROR', label: 'Com erro' },
        ],
      },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_pedidos: {
    key: 'commerce_pedidos',
    empresa: true,
    table: 'commerce_pedidos',
    label: 'Pedidos commerce',
    singular: 'Pedido commerce',
    labelFields: ['pedido_externo'],
    ops: { create: false, update: false, delete: false },
    notice:
      'PROJEÇÃO de estado dos pedidos omnichannel (token do checkout, cobrança, máquina de estados). A verdade analítica é `sales` e a operacional é `vendas` — esta tabela nunca as substitui.',
    fields: [
      { name: 'canal', label: 'Canal', type: 'text', readonly: true, search: true },
      { name: 'pedido_externo', label: 'Pedido', type: 'text', readonly: true, search: true },
      { name: 'sale_id', label: 'Venda analítica (sales)', type: 'text', readonly: true, list: false, form: false },
      { name: 'venda_id', label: 'Venda operacional', type: 'integer', readonly: true },
      { name: 'cobranca_id', label: 'Cobrança', type: 'integer', readonly: true, list: false, form: false },
      { name: 'checkout_token', label: 'Token público', type: 'text', readonly: true, unique: true, list: false, form: false },
      { name: 'chave_checkout', label: 'Chave de idempotência', type: 'text', readonly: true, uniqueEmpresa: true, list: false, form: false },
      {
        name: 'estado',
        label: 'Estado',
        type: 'select',
        readonly: true,
        options: [
          { value: 'AGUARDANDO_PAGAMENTO', label: 'Aguardando pagamento', tone: 'amber' },
          { value: 'PAGAMENTO_AUTORIZADO', label: 'Pagamento autorizado', tone: 'blue' },
          { value: 'PAGO', label: 'Pago', tone: 'green' },
          { value: 'AGUARDANDO_CORRECAO', label: 'Aguardando correção', tone: 'red' },
          { value: 'CONVERTIDO', label: 'Convertido em venda', tone: 'green' },
          { value: 'CANCELADO', label: 'Cancelado', tone: 'slate' },
          { value: 'EXPIRADO', label: 'Expirado', tone: 'slate' },
          { value: 'ESTORNADO', label: 'Estornado', tone: 'red' },
          { value: 'ERRO', label: 'Erro', tone: 'red' },
        ],
      },
      {
        name: 'pagamento_estado',
        label: 'Pagamento',
        type: 'select',
        readonly: true,
        options: [
          { value: 'PENDING', label: 'Pendente', tone: 'amber' },
          { value: 'AUTHORIZED', label: 'Autorizado', tone: 'blue' },
          { value: 'APPROVED', label: 'Aprovado', tone: 'green' },
          { value: 'REJECTED', label: 'Recusado', tone: 'red' },
          { value: 'CANCELLED', label: 'Cancelado', tone: 'slate' },
          { value: 'REFUNDED', label: 'Estornado', tone: 'red' },
          { value: 'CHARGEBACK', label: 'Chargeback', tone: 'red' },
          { value: 'EXPIRED', label: 'Expirado', tone: 'slate' },
        ],
      },
      { name: 'frete_valor', label: 'Frete (R$)', type: 'money', readonly: true },
      { name: 'desconto', label: 'Desconto (R$)', type: 'money', readonly: true },
      { name: 'cupom_codigo', label: 'Cupom', type: 'text', readonly: true },
      { name: 'total', label: 'Total (R$)', type: 'money', readonly: true },
      { name: 'comprador', label: 'Comprador', type: 'json', readonly: true, list: false, form: false },
      { name: 'endereco', label: 'Endereço', type: 'json', readonly: true, list: false, form: false },
      { name: 'expira_em', label: 'Expira em', type: 'datetime', readonly: true },
      { name: 'pago_em', label: 'Pago em', type: 'datetime', readonly: true },
      { name: 'convertido_em', label: 'Convertido em', type: 'datetime', readonly: true },
      { name: 'erro', label: 'Erro', type: 'textarea', readonly: true, wide: true },
      ...auditFields,
    ],
    filterFields: ['canal', 'estado'],
    quickFilters: [
      {
        field: 'estado',
        label: 'Estado',
        options: [
          { value: '', label: 'Todos' },
          { value: 'AGUARDANDO_PAGAMENTO', label: 'Aguardando' },
          { value: 'PAGO', label: 'Pagos' },
          { value: 'AGUARDANDO_CORRECAO', label: 'Correção' },
        ],
      },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_outbox: {
    key: 'commerce_outbox',
    empresa: true,
    table: 'commerce_outbox',
    label: 'Fila de sincronização',
    singular: 'Evento da fila',
    labelFields: ['chave'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    notice:
      'Outbox at-least-once: a chave única evita duplicar o registro; a entrega externa pode ser repetida e exige consumidor idempotente.',
    fields: [
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        readonly: true,
        options: [
          { value: 'conversao', label: 'Conversão de pedido', tone: 'blue' },
          { value: 'publicacao', label: 'Publicação', tone: 'amber' },
          { value: 'sincronizacao', label: 'Entrega externa / sincronização', tone: 'green' },
          { value: 'alerta', label: 'Alerta', tone: 'red' },
          { value: 'refund_devolucao', label: 'Estorno de devolução', tone: 'blue' },
        ],
      },
      { name: 'chave', label: 'Chave', type: 'text', readonly: true, search: true },
      {
        name: 'store_key',
        label: 'Loja',
        type: 'select',
        readonly: true,
        hint: 'RETAIL/WHOLESALE no modo multi-loja; vazio no fluxo single-store legado.',
        options: [
          { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
          { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
        ],
      },
      { name: 'payload', label: 'Payload', type: 'json', readonly: true, list: false, form: false },
      {
        name: 'estado',
        label: 'Estado',
        type: 'select',
        readonly: true,
        options: [
          { value: 'PENDENTE', label: 'Pendente', tone: 'amber' },
          { value: 'PROCESSANDO', label: 'Processando', tone: 'blue' },
          { value: 'PROCESSADO', label: 'Processado', tone: 'green' },
          { value: 'ERRO', label: 'Erro', tone: 'red' },
          { value: 'INDETERMINADO', label: 'Indeterminado', tone: 'amber' },
          { value: 'BLOQUEADO', label: 'Bloqueado (configuração pendente)', tone: 'amber' },
          { value: 'OBSOLETO', label: 'Obsoleto (encerrado)', tone: 'slate' },
        ],
      },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'claim_versao', label: 'Versão do claim', type: 'integer', readonly: true, default: 0, list: false, form: false },
      { name: 'ultimo_erro', label: 'Último erro', type: 'textarea', readonly: true, wide: true },
      { name: 'motivo_encerramento', label: 'Motivo do encerramento', type: 'textarea', readonly: true, wide: true, list: false },
      { name: 'encerrado_em', label: 'Encerrado em', type: 'datetime', readonly: true, list: false },
      { name: 'encerrado_por', label: 'Encerrado por', type: 'text', readonly: true, list: false },
      { name: 'proxima_tentativa_em', label: 'Próxima tentativa', type: 'datetime', readonly: true },
      { name: 'processado_em', label: 'Processado em', type: 'datetime', readonly: true },
      ...auditFields,
    ],
    filterFields: ['tipo', 'estado'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  // ----------------------------------------------------------------
  // WOOCOMMERCE MULTI-STORE — RETAIL / WHOLESALE (migration 0100).
  //
  // Recursos INTERNOS (sem CRUD genérico): quem grava é a publicação e a
  // sincronização — o operador lê o painel por loja, nunca digita o vínculo.
  // `woocommerce_product_links` guarda a memória externa por loja (produto e
  // variação); `woocommerce_sync_state` guarda a água-marca incremental e o
  // último erro REAL de cada loja.
  // ----------------------------------------------------------------
  woocommerce_product_links: {
    key: 'woocommerce_product_links',
    empresa: true,
    table: 'woocommerce_product_links',
    label: 'Vínculos WooCommerce',
    singular: 'Vínculo WooCommerce',
    labelFields: ['sku'],
    internal: true,
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'id', dir: 'asc' },
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'integer', readonly: true },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, options: [
        { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
        { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
      ] },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', readonly: true },
      { name: 'external_product_id', label: 'ID do produto na loja', type: 'text', readonly: true },
      { name: 'external_variation_id', label: 'ID da variação na loja', type: 'text', readonly: true },
      { name: 'sku', label: 'SKU', type: 'text', readonly: true, search: true },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'PENDING', label: 'Pendente', tone: 'amber' },
        { value: 'LINKED', label: 'Vinculado', tone: 'green' },
        { value: 'ERROR', label: 'Erro', tone: 'red' },
        { value: 'UNLINKED', label: 'Desvinculado', tone: 'slate' },
      ] },
      { name: 'synced_at', label: 'Sincronizado em', type: 'datetime', readonly: true },
      ...auditFields,
    ],
    filterFields: ['store_key', 'status', 'produto_id'],
  },

  woocommerce_sync_state: {
    key: 'woocommerce_sync_state',
    empresa: true,
    table: 'woocommerce_sync_state',
    label: 'Estado de sincronização WooCommerce',
    singular: 'Estado de sincronização WooCommerce',
    labelFields: ['store_key'],
    internal: true,
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'id', dir: 'asc' },
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'integer', readonly: true },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, options: [
        { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
        { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
      ] },
      { name: 'ultimo_pedido_em', label: 'Último pedido em', type: 'datetime', readonly: true },
      { name: 'ultima_sincronizacao_estoque_em', label: 'Última sincronização de estoque', type: 'datetime', readonly: true },
      { name: 'ultima_publicacao_em', label: 'Última publicação', type: 'datetime', readonly: true },
      { name: 'ultima_reconciliacao_em', label: 'Última reconciliação', type: 'datetime', readonly: true },
      { name: 'ultimo_erro', label: 'Último erro', type: 'textarea', readonly: true, wide: true },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', readonly: true },
      ...auditFields,
    ],
    filterFields: ['store_key'],
  },

  // ----------------------------------------------------------------
  // WOOCOMMERCE MULTI-STORE — WEBHOOKS E RECONCILIAÇÃO (migration 0101).
  //
  // Recursos INTERNOS (sem CRUD genérico): quem grava é a recepção do webhook
  // e a reconciliação. O operador LÊ o painel por loja; nunca digita a entrega
  // nem a divergência. `payload` guarda o corpo MINIMIZADO (sem PII de pedido).
  // ----------------------------------------------------------------
  woocommerce_webhook_events: {
    key: 'woocommerce_webhook_events',
    empresa: true,
    table: 'woocommerce_webhook_events',
    label: 'Entregas de webhook WooCommerce',
    singular: 'Entrega de webhook',
    labelFields: ['topic'],
    internal: true,
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'id', dir: 'desc' },
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'integer', readonly: true },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, options: [
        { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
        { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
      ] },
      { name: 'topic', label: 'Tópico', type: 'text', readonly: true, search: true },
      { name: 'recurso', label: 'Recurso', type: 'text', readonly: true },
      { name: 'external_delivery_id', label: 'ID de entrega', type: 'text', readonly: true },
      { name: 'external_resource_id', label: 'Recurso externo', type: 'text', readonly: true },
      { name: 'payload', label: 'Payload (minimizado)', type: 'json', readonly: true, list: false, form: false },
      { name: 'payload_hash', label: 'Hash do payload', type: 'text', readonly: true, list: false, form: false },
      { name: 'assinatura_ok', label: 'Assinatura OK', type: 'boolean', readonly: true },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'recebido', label: 'Recebido', tone: 'blue' },
        { value: 'enfileirado', label: 'Na fila', tone: 'amber' },
        { value: 'processado', label: 'Processado', tone: 'green' },
        { value: 'erro', label: 'Erro', tone: 'red' },
        { value: 'rejeitado', label: 'Rejeitado', tone: 'red' },
        { value: 'duplicado', label: 'Duplicado', tone: 'slate' },
      ] },
      { name: 'attempts', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'correlation_id', label: 'Correlação', type: 'text', readonly: true, list: false },
      { name: 'received_at', label: 'Recebido em', type: 'datetime', readonly: true },
      { name: 'processed_at', label: 'Processado em', type: 'datetime', readonly: true },
      { name: 'last_error', label: 'Último erro', type: 'textarea', readonly: true, wide: true },
      ...auditFields,
    ],
    filterFields: ['store_key', 'status', 'topic'],
  },

  woocommerce_reconciliacao_divergencias: {
    key: 'woocommerce_reconciliacao_divergencias',
    empresa: true,
    table: 'woocommerce_reconciliacao_divergencias',
    label: 'Divergências de reconciliação WooCommerce',
    singular: 'Divergência de reconciliação',
    labelFields: ['tipo'],
    internal: true,
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'id', dir: 'desc' },
    fields: [
      { name: 'empresa_id', label: 'Empresa', type: 'integer', readonly: true },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, options: [
        { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
        { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
      ] },
      { name: 'categoria', label: 'Categoria', type: 'select', readonly: true, options: [
        { value: 'CATALOGO', label: 'Catálogo', tone: 'blue' },
        { value: 'PRECO', label: 'Preço', tone: 'amber' },
        { value: 'ESTOQUE', label: 'Estoque', tone: 'green' },
        { value: 'PEDIDOS', label: 'Pedidos', tone: 'red' },
      ] },
      { name: 'tipo', label: 'Tipo', type: 'text', readonly: true, search: true },
      { name: 'classificacao', label: 'Classificação', type: 'select', readonly: true, options: [
        { value: 'LEGITIMA', label: 'Legítima (informativa)', tone: 'slate' },
        { value: 'AUTOMATICA', label: 'Corrigível automaticamente', tone: 'amber' },
        { value: 'HUMANA', label: 'Intervenção humana', tone: 'red' },
      ] },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', readonly: true },
      { name: 'sku', label: 'SKU', type: 'text', readonly: true, search: true },
      { name: 'external_product_id', label: 'ID externo', type: 'text', readonly: true, list: false },
      { name: 'external_variation_id', label: 'ID variação externa', type: 'text', readonly: true, list: false },
      { name: 'pedido_ref', label: 'Pedido', type: 'text', readonly: true },
      { name: 'detalhe', label: 'Detalhe', type: 'textarea', readonly: true, wide: true },
      { name: 'dados', label: 'Dados', type: 'json', readonly: true, list: false, form: false },
      { name: 'fingerprint', label: 'Identidade', type: 'text', readonly: true, list: false, form: false },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'ABERTA', label: 'Aberta', tone: 'amber' },
        { value: 'CORRIGIDA', label: 'Corrigida', tone: 'green' },
        { value: 'IGNORADA', label: 'Ignorada', tone: 'slate' },
      ] },
      { name: 'resolucao', label: 'Resolução', type: 'textarea', readonly: true, list: false, wide: true },
      { name: 'detectada_em', label: 'Detectada em', type: 'datetime', readonly: true },
      { name: 'resolvida_em', label: 'Resolvida em', type: 'datetime', readonly: true },
      ...auditFields,
    ],
    filterFields: ['store_key', 'categoria', 'status'],
  },
  // ----------------------------------------------------------------
  // FASE 6 — COMMERCE & OMNICHANNEL: reconciliação multicanal unificada
  // (migração 0110). É a visão de LEITURA de divergências entre o ERP e o
  // estado registrado de CADA canal. A trilha WooCommerce acima (0101)
  // continua sendo o detalhe por loja; esta é a visão multicanal com
  // gravidade e ação recomendada. Nada aqui sobrescreve dado canônico.
  // ----------------------------------------------------------------
  commerce_reconciliacao: {
    key: 'commerce_reconciliacao',
    table: 'commerce_reconciliacao',
    empresa: true,
    label: 'Reconciliação multicanal',
    singular: 'Divergência multicanal',
    labelFields: ['canal', 'tipo'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'detectada_em', dir: 'desc' },
    fields: [
      { name: 'canal', label: 'Canal', type: 'select', readonly: true, options: [
        { value: 'BROBOND', label: 'Site próprio', tone: 'blue' },
        { value: 'MERCADOLIVRE', label: 'Mercado Livre', tone: 'amber' },
        { value: 'NUVEMSHOP', label: 'Nuvemshop', tone: 'blue' },
        { value: 'WOOCOMMERCE', label: 'WooCommerce (RETAIL/WHOLESALE)', tone: 'slate' },
        { value: 'INSTAGRAM_SHOPPING', label: 'Instagram Shopping', tone: 'green' },
        { value: 'MERCADOPAGO', label: 'Mercado Pago', tone: 'blue' },
      ] },
      { name: 'store_key', label: 'Loja', type: 'select', readonly: true, options: [
        { value: 'RETAIL', label: 'Varejo (brobond.com.br)' },
        { value: 'WHOLESALE', label: 'Atacado (atacado.brobond.com.br)' },
      ] },
      { name: 'categoria', label: 'Categoria', type: 'select', readonly: true, options: [
        { value: 'CATALOGO', label: 'Catálogo', tone: 'blue' },
        { value: 'PRECO', label: 'Preço', tone: 'amber' },
        { value: 'ESTOQUE', label: 'Estoque', tone: 'green' },
        { value: 'PEDIDOS', label: 'Pedidos', tone: 'red' },
        { value: 'CONECTOR', label: 'Conector / fila', tone: 'slate' },
      ] },
      { name: 'tipo', label: 'Tipo', type: 'text', readonly: true, search: true },
      { name: 'classificacao', label: 'Classificação', type: 'select', readonly: true, options: [
        { value: 'LEGITIMA', label: 'Legítima (informativa)', tone: 'slate' },
        { value: 'AUTOMATICA', label: 'Corrigível automaticamente', tone: 'amber' },
        { value: 'HUMANA', label: 'Intervenção humana', tone: 'red' },
      ] },
      { name: 'severidade', label: 'Severidade', type: 'select', readonly: true, options: [
        { value: 'baixa', label: 'Baixa', tone: 'slate' },
        { value: 'media', label: 'Média', tone: 'blue' },
        { value: 'alta', label: 'Alta', tone: 'amber' },
        { value: 'critica', label: 'Crítica', tone: 'red' },
      ] },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', readonly: true },
      { name: 'sku', label: 'SKU', type: 'text', readonly: true, search: true },
      { name: 'referencia', label: 'Referência', type: 'text', readonly: true, search: true },
      { name: 'detalhe', label: 'Detalhe', type: 'textarea', readonly: true, wide: true },
      { name: 'acao_recomendada', label: 'Ação recomendada', type: 'textarea', readonly: true, wide: true, list: false },
      { name: 'dados', label: 'Dados', type: 'json', readonly: true, list: false, form: false },
      { name: 'fingerprint', label: 'Identidade', type: 'text', readonly: true, list: false, form: false },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'ABERTA', label: 'Aberta', tone: 'amber' },
        { value: 'CORRIGIDA', label: 'Corrigida', tone: 'green' },
        { value: 'IGNORADA', label: 'Ignorada', tone: 'slate' },
      ] },
      { name: 'detectada_em', label: 'Detectada em', type: 'datetime', readonly: true },
      { name: 'resolvida_em', label: 'Resolvida em', type: 'datetime', readonly: true, list: false },
    ],
    filterFields: ['canal', 'categoria', 'severidade', 'status'],
  },

  // ----------------------------------------------------------------
  // FASE 8 — ALERTAS (AI CONTROL TOWER): regra configurável + ocorrência real.
  // O motor (`server/src/alerts.ts`) tem um catálogo FIXO de detectores que leem
  // documentos canônicos; a regra só liga/desliga, ajusta limiar, severidade,
  // janela anti-spam e destinatários. Nenhum alerta executa operação crítica.
  // ----------------------------------------------------------------
  alert_rules: {
    key: 'alert_rules',
    table: 'alert_rules',
    empresa: true,
    label: 'Regras de alerta',
    singular: 'Regra de alerta',
    labelFields: ['nome', 'dominio'],
    minPerfil: 'gerente',
    ops: { create: true, update: true, delete: false },
    orderBy: { field: 'nome', dir: 'asc' },
    notice: 'A regra configura um detector REAL do catálogo. Sem regra explícita o detector opera com os limiares padrão; desativar a regra suspende o detector.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true },
      { name: 'chave', label: 'Detector', type: 'text', required: true, hint: 'Chave do detector (ex.: ruptura_estoque, margem_baixa).' },
      { name: 'dominio', label: 'Domínio', type: 'select', options: [
        { value: 'estoque', label: 'Estoque', tone: 'green' },
        { value: 'vendas', label: 'Vendas', tone: 'blue' },
        { value: 'financeiro', label: 'Financeiro', tone: 'amber' },
        { value: 'operacao', label: 'Operação', tone: 'slate' },
        { value: 'atendimento', label: 'Atendimento', tone: 'blue' },
        { value: 'marketing', label: 'Marketing', tone: 'blue' },
        { value: 'integracoes', label: 'Integrações', tone: 'red' },
      ] },
      { name: 'severidade', label: 'Severidade', type: 'select', options: [
        { value: 'baixa', label: 'Baixa', tone: 'slate' },
        { value: 'media', label: 'Média', tone: 'blue' },
        { value: 'alta', label: 'Alta', tone: 'amber' },
        { value: 'critica', label: 'Crítica', tone: 'red' },
      ] },
      { name: 'limiar', label: 'Limiares', type: 'json', hint: 'JSON com os limiares do detector (ex.: {"queda_pct": 30}).' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      { name: 'canal', label: 'Canal', type: 'select', options: [
        { value: 'interno', label: 'Interno (painel)', tone: 'slate' },
        { value: 'email', label: 'E-mail', tone: 'blue' },
        { value: 'whatsapp', label: 'WhatsApp', tone: 'green' },
        { value: 'sms', label: 'SMS', tone: 'amber' },
        { value: 'push', label: 'Push', tone: 'blue' },
        { value: 'portal', label: 'Portal', tone: 'slate' },
      ] },
      { name: 'destinatarios', label: 'Destinatários', type: 'json', list: false },
      { name: 'frequencia_minima_min', label: 'Janela anti-spam (min)', type: 'integer', min: 0, default: 0, hint: '0 = notifica sempre. Evita repetir o mesmo aviso.' },
      { name: 'silenciado_ate', label: 'Silenciado até', type: 'datetime', list: false },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, list: false, form: false },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false, form: false },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true, list: false, form: false },
    ],
    filterFields: ['dominio', 'severidade', 'ativo'],
  },
  alert_events: {
    key: 'alert_events',
    table: 'alert_events',
    empresa: true,
    label: 'Alertas',
    singular: 'Alerta',
    labelFields: ['titulo', 'dominio'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    orderBy: { field: 'ultima_deteccao', dir: 'desc' },
    notice: 'Ocorrências geradas pelo motor de alertas a partir de dados canônicos. Reconhecer/resolver/silenciar é feito na tela de Alertas.',
    fields: [
      { name: 'titulo', label: 'Título', type: 'text', readonly: true, search: true },
      { name: 'dominio', label: 'Domínio', type: 'select', readonly: true, options: [
        { value: 'estoque', label: 'Estoque', tone: 'green' },
        { value: 'vendas', label: 'Vendas', tone: 'blue' },
        { value: 'financeiro', label: 'Financeiro', tone: 'amber' },
        { value: 'operacao', label: 'Operação', tone: 'slate' },
        { value: 'atendimento', label: 'Atendimento', tone: 'blue' },
        { value: 'marketing', label: 'Marketing', tone: 'blue' },
        { value: 'integracoes', label: 'Integrações', tone: 'red' },
      ] },
      { name: 'severidade', label: 'Severidade', type: 'select', readonly: true, options: [
        { value: 'baixa', label: 'Baixa', tone: 'slate' },
        { value: 'media', label: 'Média', tone: 'blue' },
        { value: 'alta', label: 'Alta', tone: 'amber' },
        { value: 'critica', label: 'Crítica', tone: 'red' },
      ] },
      { name: 'regra_chave', label: 'Detector', type: 'text', readonly: true, search: true },
      { name: 'fingerprint', label: 'Identidade', type: 'text', readonly: true, list: false, form: false },
      { name: 'detalhe', label: 'Detalhe', type: 'textarea', readonly: true, wide: true },
      { name: 'evidencia', label: 'Evidência', type: 'json', readonly: true, list: false },
      { name: 'status', label: 'Status', type: 'select', readonly: true, options: [
        { value: 'ABERTO', label: 'Aberto', tone: 'red' },
        { value: 'CIENTE', label: 'Ciente', tone: 'amber' },
        { value: 'RESOLVIDO', label: 'Resolvido', tone: 'green' },
        { value: 'SILENCIADO', label: 'Silenciado', tone: 'slate' },
      ] },
      { name: 'ocorrencias', label: 'Ocorrências', type: 'integer', readonly: true },
      { name: 'primeira_deteccao', label: 'Primeira detecção', type: 'datetime', readonly: true, list: false },
      { name: 'ultima_deteccao', label: 'Última detecção', type: 'datetime', readonly: true },
      { name: 'ultima_notificacao_em', label: 'Última notificação', type: 'datetime', readonly: true, list: false, form: false },
      { name: 'regra_id', label: 'Regra', type: 'ref', ref: 'alert_rules', readonly: true, list: false, form: false },
      { name: 'reconhecido_por', label: 'Reconhecido por', type: 'ref', ref: 'usuarios', readonly: true, list: false, form: false },
      { name: 'reconhecido_em', label: 'Reconhecido em', type: 'datetime', readonly: true, list: false, form: false },
      { name: 'resolvido_por', label: 'Resolvido por', type: 'ref', ref: 'usuarios', readonly: true, list: false, form: false },
      { name: 'resolvido_em', label: 'Resolvido em', type: 'datetime', readonly: true, list: false },
      { name: 'resolucao', label: 'Resolução', type: 'textarea', readonly: true, list: false, form: false },
      { name: 'silenciado_ate', label: 'Silenciado até', type: 'datetime', readonly: true, list: false },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false, form: false },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime', readonly: true, list: false, form: false },
    ],
    filterFields: ['dominio', 'severidade', 'status'],
  },

  // ----------------------------------------------------------------
  // NOTIFICATION ORCHESTRATOR — uma linha por (evento, canal, destinatário).
  // `chave_idempotencia` é a dedupe: webhook repetido não reenvia mensagem.
  // Somente comunicação TRANSACIONAL; marketing tem consentimento separado e
  // não gera linhas aqui nesta rodada.
  // ----------------------------------------------------------------
  commerce_notificacoes: {
    key: 'commerce_notificacoes',
    empresa: true,
    table: 'commerce_notificacoes',
    label: 'Notificações do pedido',
    singular: 'Notificação',
    labelFields: ['evento', 'destinatario'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    notice:
      'Comunicação transacional do pedido (e-mail e WhatsApp). O pedido gera o evento no outbox; o envio é assíncrono, com retry e idempotência — falha do provedor nunca invalida o pedido.',
    fields: [
      { name: 'pedido_id', label: 'Pedido', type: 'integer', readonly: true, search: true },
      { name: 'evento', label: 'Evento de origem', type: 'text', readonly: true, search: true },
      {
        name: 'canal',
        label: 'Canal',
        type: 'select',
        readonly: true,
        options: [
          { value: 'EMAIL', label: 'E-mail', tone: 'blue' },
          { value: 'WHATSAPP', label: 'WhatsApp', tone: 'green' },
        ],
      },
      { name: 'destinatario', label: 'Destinatário', type: 'text', readonly: true, search: true },
      { name: 'template', label: 'Template', type: 'text', readonly: true },
      {
        name: 'estado',
        label: 'Estado',
        type: 'select',
        readonly: true,
        options: [
          { value: 'PENDENTE', label: 'Pendente', tone: 'amber' },
          { value: 'PROCESSANDO', label: 'Processando', tone: 'blue' },
          { value: 'ENVIADO', label: 'Enviado', tone: 'green' },
          { value: 'ERRO', label: 'Erro', tone: 'red' },
          // IGNORADO = evento consolidado em outra mensagem (sem envio duplicado).
          // "Não configurado" é PENDENTE + provider_status NAO_CONFIGURADO.
          { value: 'IGNORADO', label: 'Consolidado (sem envio)', tone: 'slate' },
        ],
      },
      { name: 'tentativas', label: 'Tentativas', type: 'integer', readonly: true },
      { name: 'ultimo_erro', label: 'Último erro', type: 'textarea', readonly: true, wide: true },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', readonly: true, list: false },
      { name: 'enviado_em', label: 'Aceito/enviado em', type: 'datetime', readonly: true },
      { name: 'provider_message_id', label: 'ID no provedor', type: 'text', readonly: true },
      { name: 'provider_status', label: 'Status do provedor', type: 'text', readonly: true },
      ...auditFields,
    ],
    filterFields: ['evento', 'canal', 'estado'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_promocoes: {
    key: 'commerce_promocoes',
    empresa: true,
    table: 'commerce_promocoes',
    label: 'Promoções',
    singular: 'Promoção',
    labelFields: ['nome'],
    minPerfil: 'gerente',
    ops: ALL_OPS,
    notice:
      'Promoção automática da vitrine por período e valor mínimo. Promoção e cupom NÃO acumulam — o checkout aplica o MAIOR desconto (regra pura em commerce/regras.ts, coberta pelo oráculo).',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, maxLength: 120, search: true },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'percentual',
        options: [
          { value: 'percentual', label: 'Percentual (%)', tone: 'green' },
          { value: 'valor', label: 'Valor fixo (R$)', tone: 'blue' },
        ],
      },
      { name: 'valor', label: 'Valor', type: 'number', required: true, min: 0, hint: 'Percentual 0–100 ou valor em R$.' },
      {
        name: 'escopo',
        label: 'Escopo',
        type: 'select',
        required: true,
        default: 'pedido',
        options: [
          { value: 'pedido', label: 'Pedido inteiro', tone: 'slate' },
          { value: 'produto', label: 'Produtos específicos', tone: 'blue' },
          { value: 'categoria', label: 'Categorias', tone: 'amber' },
        ],
        hint: 'Produto/categoria descontam apenas o subtotal ELEGÍVEL (alvos), nunca o pedido inteiro.',
      },
      {
        name: 'canal',
        label: 'Canal',
        type: 'select',
        required: true,
        default: 'todos',
        options: [
          { value: 'todos', label: 'Todos os canais', tone: 'slate' },
          { value: 'varejo', label: 'Varejo', tone: 'green' },
          { value: 'atacado', label: 'Atacado', tone: 'blue' },
        ],
        hint: 'Restringe a elegibilidade ao canal do cliente.',
      },
      { name: 'prioridade', label: 'Prioridade', type: 'integer', default: 0, hint: 'Desempate quando dois descontos empatam (maior vence; empate → a mais recente).' },
      { name: 'minimo_pedido', label: 'Pedido mínimo (R$)', type: 'money', min: 0, default: 0 },
      { name: 'data_inicio', label: 'Início', type: 'date', required: true },
      { name: 'data_fim', label: 'Fim', type: 'date', list: true, hint: 'Vazio = sem fim programado.' },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      { name: 'criado_por', label: 'Criada por', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      ...auditFields,
    ],
    filterFields: ['tipo', 'ativo'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_promocao_alvos: {
    key: 'commerce_promocao_alvos',
    empresa: true,
    internal: true,
    table: 'commerce_promocao_alvos',
    label: 'Alvos da Promoção',
    singular: 'Alvo',
    labelFields: ['promocao_id'],
    minPerfil: 'gerente',
    ops: { create: false, update: false, delete: false },
    notice:
      'Alvos de uma promoção escopada (produto OU categoria). Gerenciados pela própria promoção em commerce/promocoes.ts; nunca expostos como CRUD.',
    fields: [
      { name: 'promocao_id', label: 'Promoção', type: 'ref', ref: 'commerce_promocoes' },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos' },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime', readonly: true, list: false },
    ],
  },

  commerce_cupons: {
    key: 'commerce_cupons',
    empresa: true,
    table: 'commerce_cupons',
    label: 'Cupons',
    singular: 'Cupom',
    labelFields: ['codigo'],
    minPerfil: 'gerente',
    ops: ALL_OPS,
    notice:
      'Cupom de desconto por código (validade, mínimo e limite de uso por empresa). O checkout valida no servidor — o front nunca confia no próprio cálculo.',
    fields: [
      { name: 'codigo', label: 'Código', type: 'text', required: true, uniqueEmpresa: true, search: true, maxLength: 40, hint: 'Maiúsculas sem espaços; o cliente digita no carrinho.' },
      {
        name: 'tipo',
        label: 'Tipo',
        type: 'select',
        required: true,
        default: 'percentual',
        options: [
          { value: 'percentual', label: 'Percentual (%)', tone: 'green' },
          { value: 'valor', label: 'Valor fixo (R$)', tone: 'blue' },
        ],
      },
      { name: 'valor', label: 'Valor', type: 'number', required: true, min: 0 },
      { name: 'minimo_pedido', label: 'Pedido mínimo (R$)', type: 'money', min: 0, default: 0 },
      { name: 'uso_maximo', label: 'Limite de usos', type: 'integer', min: 1, list: true, hint: 'Vazio = ilimitado.' },
      { name: 'uso_atual', label: 'Usos', type: 'integer', min: 0, readonly: true, default: 0 },
      { name: 'validade', label: 'Válido até', type: 'date' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, form: false },
      ...auditFields,
    ],
    filterFields: ['ativo'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  commerce_rastreio: {
    key: 'commerce_rastreio',
    empresa: true,
    table: 'commerce_rastreio',
    label: 'Rastreio de entrega',
    singular: 'Rastreio',
    labelFields: ['codigo'],
    ops: { create: true, update: true, delete: false },
    notice:
      'Código/URL/transportadora da entrega COMERCIAL. A etapa canônica de expedição continua em `vendas.expedicao_etapa` (Expedição) — aqui é só o rastreio do envio.',
    fields: [
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', required: true },
      { name: 'transportadora', label: 'Transportadora', type: 'text', maxLength: 80, search: true },
      { name: 'codigo', label: 'Código de rastreio', type: 'text', maxLength: 80, search: true },
      { name: 'url', label: 'URL de rastreio', type: 'text', maxLength: 300, list: false },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        required: true,
        default: 'postado',
        options: [
          { value: 'postado', label: 'Postado', tone: 'blue' },
          { value: 'em_transito', label: 'Em trânsito', tone: 'amber' },
          { value: 'saiu_entrega', label: 'Saiu para entrega', tone: 'amber' },
          { value: 'entregue', label: 'Entregue', tone: 'green' },
          { value: 'devolvido', label: 'Devolvido', tone: 'slate' },
          { value: 'extraviado', label: 'Extraviado', tone: 'red' },
        ],
      },
      { name: 'estimativa_em', label: 'Entrega estimada', type: 'date', list: false },
      ...auditFields,
    ],
    filterFields: ['status', 'transportadora'],
    orderBy: { field: 'id', dir: 'desc' },
  },

  // ==========================================================================
  // ONDAS 4–5 / D2 — GROWTH: marketing automation, loyalty, affiliate, matches.
  // ==========================================================================
  marketing_automations: {
    key: 'marketing_automations',
    table: 'marketing_automations',
    label: 'Automações de marketing',
    singular: 'Automação',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Gatilho → condição → ação. Cada disparo grava uma execução idempotente; a automação não altera pedido, pagamento nem estoque por conta própria.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'trigger_tipo', label: 'Gatilho', type: 'select', required: true, search: true, options: [
        { value: 'pedido_criado', label: 'Pedido criado', tone: 'blue' },
        { value: 'pedido_pago', label: 'Pedido pago', tone: 'green' },
        { value: 'cliente_inativo', label: 'Cliente inativo', tone: 'amber' },
        { value: 'carrinho_abandonado', label: 'Carrinho abandonado', tone: 'amber' },
        { value: 'ticket_aberto', label: 'Ticket aberto', tone: 'slate' },
        { value: 'aniversario', label: 'Aniversário', tone: 'blue' },
      ] },
      { name: 'trigger_valor', label: 'Valor do gatilho', type: 'text', maxLength: 120, list: false, hint: 'Ex.: dias de inatividade.' },
      { name: 'condicao', label: 'Condição (JSON)', type: 'json', list: false },
      { name: 'acao_tipo', label: 'Ação', type: 'select', required: true, search: true, options: [
        { value: 'enviar_mensagem', label: 'Enviar mensagem', tone: 'blue' },
        { value: 'aplicar_cupom', label: 'Aplicar cupom', tone: 'green' },
        { value: 'creditar_pontos', label: 'Creditar pontos', tone: 'amber' },
        { value: 'criar_tarefa', label: 'Criar tarefa', tone: 'slate' },
        { value: 'notificar_equipe', label: 'Notificar equipe', tone: 'slate' },
      ] },
      { name: 'canal', label: 'Canal', type: 'select', required: true, default: 'interno', search: true, options: SERVICE_CANAL },
      { name: 'template_id', label: 'Campanha/template', type: 'ref', ref: 'crm_campanhas', search: true },
      { name: 'limite_frequencia_dias', label: 'Limite de frequência (dias)', type: 'integer', min: 0, list: false, hint: 'No máximo uma execução por cliente dentro desta janela. Vazio/0 = sem limite. Evita mensagem repetida.' },
      { name: 'ativo', label: 'Ativa', type: 'boolean', default: true },
      ...auditFields,
    ],
    filterFields: ['trigger_tipo', 'acao_tipo', 'canal', 'ativo'],
    orderBy: { field: 'nome', dir: 'asc' },
  },
  marketing_automation_runs: {
    key: 'marketing_automation_runs',
    table: 'marketing_automation_runs',
    label: 'Execuções de automação',
    singular: 'Execução',
    labelFields: ['estado'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Trilha append-only de disparos. Cada execução carrega uma chave de idempotência: repetir a chave não gera segundo efeito.',
    fields: [
      { name: 'automacao_id', label: 'Automação', type: 'ref', ref: 'marketing_automations', required: true, search: true },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', search: true },
      { name: 'pedido_id', label: 'Pedido', type: 'integer', search: true },
      { name: 'estado', label: 'Estado', type: 'select', required: true, default: 'executada', search: true, options: [
        { value: 'executada', label: 'Executada', tone: 'blue' },
        { value: 'entregue', label: 'Entregue', tone: 'green' },
        { value: 'interagiu', label: 'Interagiu', tone: 'amber' },
        { value: 'converteu', label: 'Converteu', tone: 'green' },
        { value: 'falhou', label: 'Falhou', tone: 'red' },
      ] },
      { name: 'entregue_em', label: 'Entregue em', type: 'datetime', list: false },
      { name: 'interagiu_em', label: 'Interagiu em', type: 'datetime', list: false },
      { name: 'converteu_em', label: 'Converteu em', type: 'datetime', list: false },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', list: false, form: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['automacao_id', 'cliente_id', 'estado'],
  },
  loyalty_programs: {
    key: 'loyalty_programs',
    table: 'loyalty_programs',
    label: 'Programas de fidelidade',
    singular: 'Programa',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Programa de pontos. O saldo NUNCA é uma coluna mutável: é a soma dos movimentos, e cada movimento tem chave de idempotência (sem crédito duplicado).',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'pontos_por_real', label: 'Pontos por R$ 1', type: 'number', required: true, default: 1, min: 0 },
      { name: 'validade_dias', label: 'Validade (dias)', type: 'integer', min: 1, hint: 'Vazio = pontos não expiram.' },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      ...auditFields,
    ],
    filterFields: ['ativo'],
    orderBy: { field: 'nome', dir: 'asc' },
    uso: { recurso: 'loyalty_tiers', campo: 'programa_id', singular: 'nível', plural: 'níveis' },
  },
  loyalty_tiers: {
    key: 'loyalty_tiers',
    table: 'loyalty_tiers',
    label: 'Níveis de fidelidade',
    singular: 'Nível',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Faixas de pontos do programa com o benefício correspondente.',
    fields: [
      { name: 'programa_id', label: 'Programa', type: 'ref', ref: 'loyalty_programs', required: true, search: true },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'pontos_minimos', label: 'Pontos mínimos', type: 'integer', required: true, default: 0, min: 0 },
      { name: 'beneficio', label: 'Benefício', type: 'text', maxLength: 300 },
    ],
    orderBy: { field: 'pontos_minimos', dir: 'asc' },
    filterFields: ['programa_id'],
  },
  loyalty_movements: {
    key: 'loyalty_movements',
    table: 'loyalty_movements',
    label: 'Movimentos de pontos',
    singular: 'Movimento',
    labelFields: ['tipo'],
    empresa: true,
    // Trilha de saldo: gravada pelo servidor (crédito/resgate/expiração), append-only.
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Crédito, resgate, expiração e estorno de pontos. Append-only: o saldo é a soma dos movimentos, nunca um campo editável.',
    fields: [
      { name: 'programa_id', label: 'Programa', type: 'ref', ref: 'loyalty_programs', required: true, search: true },
      { name: 'cliente_id', label: 'Cliente', type: 'ref', ref: 'clientes', required: true, search: true },
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, search: true, options: [
        { value: 'credito', label: 'Crédito', tone: 'green' },
        { value: 'resgate', label: 'Resgate', tone: 'amber' },
        { value: 'expiracao', label: 'Expiração', tone: 'slate' },
        { value: 'estorno', label: 'Estorno', tone: 'red' },
      ] },
      { name: 'pontos', label: 'Pontos', type: 'integer', required: true, hint: 'Positivo credita, negativo debita.' },
      { name: 'venda_id', label: 'Venda', type: 'ref', ref: 'vendas', search: true, list: false },
      { name: 'expira_em', label: 'Expira em', type: 'datetime', list: false },
      { name: 'descricao', label: 'Descrição', type: 'text', maxLength: 300 },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', list: false, form: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['programa_id', 'cliente_id', 'tipo'],
  },
  affiliate_commissions: {
    key: 'affiliate_commissions',
    table: 'affiliate_commissions',
    label: 'Comissões de afiliado',
    singular: 'Comissão',
    labelFields: ['status'],
    empresa: true,
    // Apurada pelo servidor a partir da atribuição real — append-only na API.
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Comissão derivada da ATRIBUIÇÃO real (creator_attributions). Sem atribuição elegível não há comissão, e a chave de idempotência impede comissão duplicada.',
    fields: [
      { name: 'partnership_id', label: 'Parceria', type: 'ref', ref: 'creator_partnerships', required: true, search: true },
      { name: 'attribution_id', label: 'Atribuição', type: 'ref', ref: 'creator_attributions', search: true },
      { name: 'pedido_id', label: 'Pedido', type: 'integer', search: true },
      { name: 'base_valor', label: 'Base', type: 'money', min: 0 },
      { name: 'percentual', label: 'Percentual (%)', type: 'number', min: 0 },
      { name: 'valor', label: 'Comissão', type: 'money', min: 0 },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'apurada', search: true, options: [
        { value: 'apurada', label: 'Apurada', tone: 'blue' },
        { value: 'paga', label: 'Paga', tone: 'green' },
        { value: 'estornada', label: 'Estornada', tone: 'red' },
      ] },
      { name: 'lancamento_id', label: 'Lançamento', type: 'ref', ref: 'lancamentos_financeiros', search: true, list: false },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', list: false, form: false },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['partnership_id', 'status'],
  },
  creator_matches: {
    key: 'creator_matches',
    table: 'creator_matches',
    label: 'Matches de creators',
    singular: 'Match',
    labelFields: ['status'],
    empresa: true,
    // Recurso INTERNO do bounded context CREATORS (como creator_profiles): o
    // CRUD real passa pelos handlers dedicados de `creators.ts` — idempotentes,
    // auditados e recortados por empresa. Não aparece na API genérica nem no menu.
    internal: true,
    ops: READ_ONLY,
    notice: 'Afinidade real entre creator, campanha e categoria, com score e evidência. Não é recomendação algorítmica fabricada.',
    fields: [
      { name: 'creator_id', label: 'Creator', type: 'ref', ref: 'creator_profiles', required: true, search: true },
      { name: 'campaign_id', label: 'Campanha', type: 'ref', ref: 'creator_campaigns', search: true },
      { name: 'categoria_id', label: 'Categoria', type: 'ref', ref: 'categorias', search: true },
      { name: 'score', label: 'Score', type: 'number', min: 0 },
      { name: 'evidencia', label: 'Evidência (JSON)', type: 'json', list: false },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'sugerido', search: true, options: [
        { value: 'sugerido', label: 'Sugerido', tone: 'blue' },
        { value: 'aceito', label: 'Aceito', tone: 'green' },
        { value: 'descartado', label: 'Descartado', tone: 'slate' },
      ] },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'score', dir: 'desc' },
    filterFields: ['creator_id', 'campaign_id', 'status'],
  },
  creator_outreach: {
    key: 'creator_outreach',
    table: 'creator_outreach',
    label: 'Outreach de creators',
    singular: 'Contato',
    labelFields: ['assunto'],
    empresa: true,
    // Recurso INTERNO do bounded context CREATORS (como creator_profiles): o
    // CRUD real passa pelos handlers dedicados de `creators.ts` — idempotentes,
    // auditados e recortados por empresa. Não aparece na API genérica nem no menu.
    internal: true,
    ops: READ_ONLY,
    notice: 'Registro do contato com o creator. O ENVIO real depende de provedor homologado — aqui a mensagem é rascunhada e seu estado registrado, sem simular entrega.',
    fields: [
      { name: 'creator_id', label: 'Creator', type: 'ref', ref: 'creator_profiles', required: true, search: true },
      { name: 'partnership_id', label: 'Parceria', type: 'ref', ref: 'creator_partnerships', search: true },
      { name: 'canal', label: 'Canal', type: 'select', required: true, default: 'email', search: true, options: [
        { value: 'email', label: 'E-mail', tone: 'blue' },
        { value: 'whatsapp', label: 'WhatsApp', tone: 'green' },
        { value: 'instagram', label: 'Instagram', tone: 'amber' },
        { value: 'telefone', label: 'Telefone', tone: 'blue' },
        { value: 'outro', label: 'Outro', tone: 'slate' },
      ] },
      { name: 'assunto', label: 'Assunto', type: 'text', search: true, maxLength: 160 },
      { name: 'mensagem', label: 'Mensagem', type: 'textarea', maxLength: 4000, list: false, wide: true },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'rascunho', search: true, options: [
        { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
        { value: 'enviado', label: 'Enviado', tone: 'blue' },
        { value: 'respondido', label: 'Respondido', tone: 'green' },
        { value: 'sem_resposta', label: 'Sem resposta', tone: 'amber' },
      ] },
      { name: 'enviado_em', label: 'Enviado em', type: 'datetime', readonly: true, list: false },
      { name: 'respondido_em', label: 'Respondido em', type: 'datetime', readonly: true, list: false },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['creator_id', 'canal', 'status'],
  },

  // ==========================================================================
  // ONDAS 4–5 / D3–D7 — BI, AI, DEMAND/SUPPLY, WMS/TMS/SUPPLIER, EPM.
  // ==========================================================================
  bi_read_models: {
    key: 'bi_read_models',
    table: 'bi_read_models',
    label: 'Projeções de BI',
    singular: 'Projeção',
    labelFields: ['metrica'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Projeção de leitura reconstruída dos documentos canônicos. Toda linha carrega empresa, origem, período, dimensão, métrica e timestamp.',
    fields: [
      { name: 'origem', label: 'Origem', type: 'text', required: true, search: true },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true, hint: 'AAAA-MM.' },
      { name: 'dimensao', label: 'Dimensão', type: 'text', required: true, search: true },
      { name: 'dimensao_valor', label: 'Valor da dimensão', type: 'text', search: true },
      { name: 'metrica', label: 'Métrica', type: 'text', required: true, search: true },
      { name: 'valor', label: 'Valor', type: 'number' },
      { name: 'gerado_em', label: 'Gerado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['origem', 'periodo', 'dimensao', 'metrica'],
  },
  ai_providers: {
    key: 'ai_providers',
    table: 'ai_providers',
    label: 'Provedores de IA',
    singular: 'Provedor',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'admin',
    notice: 'Camada central de IA: provedor, modelo, limite de custo e fallback. Nenhuma integração de IA fora daqui.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120, uniqueEmpresa: true },
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, default: 'interno', search: true, options: [
        { value: 'interno', label: 'Interno', tone: 'slate' },
        { value: 'externo', label: 'Externo', tone: 'blue' },
        { value: 'heuristica', label: 'Heurística', tone: 'amber' },
      ] },
      { name: 'modelo', label: 'Modelo', type: 'text', maxLength: 120 },
      { name: 'limite_mensal_custo', label: 'Limite mensal (R$)', type: 'money', min: 0, list: false },
      { name: 'fallback_provider_id', label: 'Fallback', type: 'ref', ref: 'ai_providers', list: false },
      { name: 'ativo', label: 'Ativo', type: 'boolean', default: true },
      ...auditAppendOnly,
    ],
    filterFields: ['tipo', 'ativo'],
    orderBy: { field: 'nome', dir: 'asc' },
  },
  ai_prompts: {
    key: 'ai_prompts',
    table: 'ai_prompts',
    label: 'Prompts de IA',
    singular: 'Prompt',
    labelFields: ['chave'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'admin',
    notice: 'Prompt versionado. A versão nova não sobrescreve a antiga — a execução registra qual versão usou.',
    fields: [
      { name: 'chave', label: 'Chave', type: 'text', required: true, search: true, maxLength: 80 },
      { name: 'versao', label: 'Versão', type: 'integer', required: true, default: 1, min: 1 },
      { name: 'conteudo', label: 'Conteúdo', type: 'textarea', required: true, maxLength: 8000, list: false, wide: true },
      ...auditAppendOnly,
    ],
    filterFields: ['chave'],
    orderBy: { field: 'id', dir: 'desc' },
  },
  ai_executions: {
    key: 'ai_executions',
    table: 'ai_executions',
    label: 'Execuções de IA',
    singular: 'Execução',
    labelFields: ['finalidade'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Registro de cada execução: provedor, prompt, custo, estado e fallback. Auditável e append-only.',
    fields: [
      { name: 'provider_id', label: 'Provedor', type: 'ref', ref: 'ai_providers', search: true },
      { name: 'prompt_id', label: 'Prompt', type: 'ref', ref: 'ai_prompts', search: true },
      { name: 'finalidade', label: 'Finalidade', type: 'text', required: true, search: true },
      { name: 'entrada', label: 'Entrada (JSON)', type: 'json', list: false },
      { name: 'resultado', label: 'Resultado (JSON)', type: 'json', list: false },
      { name: 'custo', label: 'Custo', type: 'money', min: 0 },
      { name: 'estado', label: 'Estado', type: 'select', required: true, default: 'sucesso', search: true, options: [
        { value: 'sucesso', label: 'Sucesso', tone: 'green' },
        { value: 'falha', label: 'Falha', tone: 'red' },
        { value: 'fallback', label: 'Fallback', tone: 'amber' },
      ] },
      { name: 'erro', label: 'Erro', type: 'text', maxLength: 500, list: false },
      { name: 'chave_idempotencia', label: 'Chave de idempotência', type: 'text', maxLength: 160, readonly: true, form: false, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['finalidade', 'estado'],
  },
  ai_recommendations: {
    key: 'ai_recommendations',
    table: 'ai_recommendations',
    label: 'Recomendações de IA',
    singular: 'Recomendação',
    labelFields: ['dominio'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Recomendação com score e evidência. NUNCA altera estoque, pagamento, financeiro ou pedido por conta própria — exige decisão humana registrada.',
    fields: [
      { name: 'execucao_id', label: 'Execução', type: 'ref', ref: 'ai_executions', search: true, list: false },
      { name: 'dominio', label: 'Domínio', type: 'select', required: true, search: true, options: [
        { value: 'sales', label: 'Vendas', tone: 'blue' },
        { value: 'customer', label: 'Cliente', tone: 'blue' },
        { value: 'marketing', label: 'Marketing', tone: 'amber' },
        { value: 'inventory', label: 'Estoque', tone: 'slate' },
        { value: 'demand', label: 'Demanda', tone: 'amber' },
        { value: 'commerce', label: 'Commerce', tone: 'green' },
      ] },
      { name: 'modelo', label: 'Modelo', type: 'text', maxLength: 120, list: false },
      { name: 'score', label: 'Score', type: 'number', min: 0 },
      { name: 'evidencia', label: 'Evidência (JSON)', type: 'json', list: false },
      { name: 'recomendacao', label: 'Recomendação', type: 'textarea', required: true, maxLength: 2000, wide: true },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'pendente', search: true, options: [
        { value: 'pendente', label: 'Pendente', tone: 'amber' },
        { value: 'aceita', label: 'Aceita', tone: 'green' },
        { value: 'rejeitada', label: 'Rejeitada', tone: 'red' },
        { value: 'aplicada', label: 'Aplicada', tone: 'green' },
      ] },
      { name: 'decidido_por', label: 'Decidido por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'decidido_em', label: 'Decidido em', type: 'datetime', readonly: true, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['dominio', 'status'],
  },
  demand_forecasts: {
    key: 'demand_forecasts',
    table: 'demand_forecasts',
    label: 'Previsão de demanda',
    singular: 'Previsão',
    labelFields: ['periodo'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Forecast derivado do histórico real de vendas: histórico, sazonalidade, tendência e exceção por produto e período.',
    fields: [
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'historico', label: 'Histórico', type: 'number' },
      { name: 'sazonalidade', label: 'Sazonalidade', type: 'number' },
      { name: 'tendencia', label: 'Tendência', type: 'number' },
      { name: 'forecast', label: 'Forecast', type: 'number' },
      { name: 'excecao', label: 'Exceção', type: 'text', search: true },
      { name: 'metodo', label: 'Método', type: 'text' },
      { name: 'gerado_em', label: 'Gerado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['produto_id', 'periodo'],
  },
  supply_plans: {
    key: 'supply_plans',
    table: 'supply_plans',
    label: 'Planos de suprimento',
    singular: 'Plano',
    labelFields: ['periodo'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'DEMAND → SUPPLY PLAN → MRP. Necessidade = demanda − estoque atual; a execução gera ordens no MRP existente.',
    fields: [
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'produto_id', label: 'Produto', type: 'ref', ref: 'produtos', required: true, search: true },
      { name: 'demanda', label: 'Demanda', type: 'number' },
      { name: 'estoque_atual', label: 'Estoque atual', type: 'number' },
      { name: 'necessidade', label: 'Necessidade', type: 'number' },
      { name: 'mrp_ordens', label: 'Ordens MRP', type: 'integer' },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'planejado', search: true, options: [
        { value: 'planejado', label: 'Planejado', tone: 'blue' },
        { value: 'aprovado', label: 'Aprovado', tone: 'green' },
        { value: 'executado', label: 'Executado', tone: 'slate' },
      ] },
      { name: 'gerado_em', label: 'Gerado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['periodo', 'produto_id', 'status'],
  },
  sop_scenarios: {
    key: 'sop_scenarios',
    table: 'sop_scenarios',
    label: 'Cenários S&OP',
    singular: 'Cenário',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'DEMAND → SUPPLY → CAPACITY → FINANCIAL IMPACT → SCENARIO → APPROVAL. A aprovação fica registrada com autor e data.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'demanda_total', label: 'Demanda total', type: 'number' },
      { name: 'capacidade_total', label: 'Capacidade total', type: 'number' },
      { name: 'impacto_financeiro', label: 'Impacto financeiro', type: 'money' },
      { name: 'detalhe', label: 'Detalhe (JSON)', type: 'json', list: false },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'rascunho', search: true, options: [
        { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
        { value: 'aprovado', label: 'Aprovado', tone: 'green' },
        { value: 'rejeitado', label: 'Rejeitado', tone: 'red' },
      ] },
      { name: 'aprovado_por', label: 'Aprovado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      { name: 'aprovado_em', label: 'Aprovado em', type: 'datetime', readonly: true, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['periodo', 'status'],
  },
  envio_ocorrencias: {
    key: 'envio_ocorrencias',
    table: 'envio_ocorrencias',
    label: 'Ocorrências de envio',
    singular: 'Ocorrência',
    labelFields: ['tipo'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Ocorrências do TMS sobre o envio existente (atraso, avaria, extravio, tentativa, entrega). Não é um segundo OMS.',
    fields: [
      { name: 'envio_id', label: 'Envio', type: 'ref', ref: 'envios', required: true, search: true },
      { name: 'tipo', label: 'Tipo', type: 'select', required: true, search: true, options: [
        { value: 'atraso', label: 'Atraso', tone: 'amber' },
        { value: 'avaria', label: 'Avaria', tone: 'red' },
        { value: 'extravio', label: 'Extravio', tone: 'red' },
        { value: 'tentativa_entrega', label: 'Tentativa de entrega', tone: 'blue' },
        { value: 'recusa', label: 'Recusa', tone: 'amber' },
        { value: 'devolvido', label: 'Devolvido', tone: 'slate' },
        { value: 'entregue', label: 'Entregue', tone: 'green' },
        { value: 'outro', label: 'Outro', tone: 'slate' },
      ] },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 1000, list: false, wide: true },
      { name: 'criado_por', label: 'Registrado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['envio_id', 'tipo'],
  },
  fornecedor_scorecards: {
    key: 'fornecedor_scorecards',
    table: 'fornecedor_scorecards',
    label: 'Scorecard de fornecedor',
    singular: 'Scorecard',
    labelFields: ['periodo'],
    empresa: true,
    ops: READ_ONLY,
    minPerfil: 'gerente',
    notice: 'Desempenho real do fornecedor no período: lead time, qualidade, entrega, OTIF, preço e ocorrências.',
    fields: [
      { name: 'fornecedor_id', label: 'Fornecedor', type: 'ref', ref: 'fornecedores', required: true, search: true },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'lead_time_dias', label: 'Lead time (dias)', type: 'number' },
      { name: 'qualidade_pct', label: 'Qualidade (%)', type: 'number' },
      { name: 'entrega_pct', label: 'Entrega (%)', type: 'number' },
      { name: 'otif_pct', label: 'OTIF (%)', type: 'number' },
      { name: 'preco_indice', label: 'Índice de preço', type: 'number' },
      { name: 'ocorrencias', label: 'Ocorrências', type: 'integer' },
      { name: 'gerado_em', label: 'Gerado em', type: 'datetime', readonly: true },
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['fornecedor_id', 'periodo'],
  },
  epm_budgets: {
    key: 'epm_budgets',
    table: 'epm_budgets',
    label: 'Orçamentos (EPM)',
    singular: 'Orçamento',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Orçado por conta e centro de custo EXISTENTES. O realizado vem do financeiro real; a variação é calculada, nunca digitada.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'conta_id', label: 'Conta', type: 'ref', ref: 'plano_contas', search: true },
      { name: 'centro_custo_id', label: 'Centro de custo', type: 'ref', ref: 'centros_custo', search: true },
      { name: 'categoria_financeira_id', label: 'Categoria financeira (realizado)', type: 'ref', ref: 'categorias_financeiras', search: true, hint: 'Dimensão do lançamento financeiro que alimenta o realizado desta linha.' },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      { name: 'valor_orcado', label: 'Valor orçado', type: 'money', min: 0 },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'rascunho', search: true, options: [
        { value: 'rascunho', label: 'Rascunho', tone: 'slate' },
        { value: 'aprovado', label: 'Aprovado', tone: 'green' },
        { value: 'revisado', label: 'Revisado', tone: 'amber' },
      ] },
      ...auditFields,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['periodo', 'status', 'centro_custo_id'],
  },
  epm_scenarios: {
    key: 'epm_scenarios',
    table: 'epm_scenarios',
    label: 'Cenários financeiros',
    singular: 'Cenário',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Cenário de forecast com premissas e resultado projetado. Complementa Budget × Actual × Variance.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 120 },
      { name: 'periodo', label: 'Período', type: 'text', required: true, search: true },
      { name: 'premissas', label: 'Premissas (JSON)', type: 'json', list: false },
      { name: 'receita_projetada', label: 'Receita projetada', type: 'money' },
      { name: 'custo_projetado', label: 'Custo projetado', type: 'money' },
      { name: 'resultado_projetado', label: 'Resultado projetado', type: 'money' },
      { name: 'criado_por', label: 'Criado por', type: 'ref', ref: 'usuarios', readonly: true, list: false },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['periodo'],
  },
  epm_assets: {
    key: 'epm_assets',
    table: 'epm_assets',
    label: 'Ativos',
    singular: 'Ativo',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Ativo imobilizado com localização, status e valor. Manutenção e histórico de custos ficam registrados no próprio ativo.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 160 },
      { name: 'localizacao', label: 'Localização', type: 'text', search: true, maxLength: 160 },
      { name: 'valor_aquisicao', label: 'Valor de aquisição', type: 'money', min: 0 },
      { name: 'valor_depreciado', label: 'Valor depreciado', type: 'money', min: 0 },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'ativo', search: true, options: [
        { value: 'ativo', label: 'Ativo', tone: 'green' },
        { value: 'manutencao', label: 'Em manutenção', tone: 'amber' },
        { value: 'baixado', label: 'Baixado', tone: 'slate' },
        { value: 'vendido', label: 'Vendido', tone: 'blue' },
      ] },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['status', 'localizacao'],
  },
  epm_projects: {
    key: 'epm_projects',
    table: 'epm_projects',
    label: 'Projetos',
    singular: 'Projeto',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Projeto com orçamento, custo real, status e cronograma. As etapas/tarefas ficam em epm_project_tasks.',
    fields: [
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 160 },
      { name: 'descricao', label: 'Descrição', type: 'textarea', maxLength: 2000, list: false, wide: true },
      { name: 'inicio', label: 'Início', type: 'date' },
      { name: 'fim_previsto', label: 'Fim previsto', type: 'date' },
      { name: 'orcamento', label: 'Orçamento', type: 'money', min: 0 },
      { name: 'custo_real', label: 'Custo real', type: 'money', min: 0 },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'planejado', search: true, options: [
        { value: 'planejado', label: 'Planejado', tone: 'slate' },
        { value: 'em_andamento', label: 'Em andamento', tone: 'blue' },
        { value: 'concluido', label: 'Concluído', tone: 'green' },
        { value: 'cancelado', label: 'Cancelado', tone: 'red' },
      ] },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      ...auditFields,
    ],
    orderBy: { field: 'nome', dir: 'asc' },
    filterFields: ['status'],
    uso: { recurso: 'epm_project_tasks', campo: 'projeto_id', singular: 'tarefa', plural: 'tarefas' },
  },
  epm_project_tasks: {
    key: 'epm_project_tasks',
    table: 'epm_project_tasks',
    label: 'Tarefas do projeto',
    singular: 'Tarefa',
    labelFields: ['nome'],
    empresa: true,
    ops: ALL_OPS,
    minPerfil: 'gerente',
    notice: 'Etapa/tarefa do projeto com responsável, custo, prazo e situação.',
    fields: [
      { name: 'projeto_id', label: 'Projeto', type: 'ref', ref: 'epm_projects', required: true, search: true },
      { name: 'nome', label: 'Nome', type: 'text', required: true, search: true, maxLength: 160 },
      { name: 'responsavel_id', label: 'Responsável', type: 'ref', ref: 'usuarios', search: true },
      { name: 'custo', label: 'Custo', type: 'money', min: 0 },
      { name: 'status', label: 'Situação', type: 'select', required: true, default: 'pendente', search: true, options: [
        { value: 'pendente', label: 'Pendente', tone: 'slate' },
        { value: 'em_andamento', label: 'Em andamento', tone: 'blue' },
        { value: 'concluida', label: 'Concluída', tone: 'green' },
        { value: 'bloqueada', label: 'Bloqueada', tone: 'red' },
      ] },
      { name: 'prazo', label: 'Prazo', type: 'date' },
      ...auditAppendOnly,
    ],
    orderBy: { field: 'id', dir: 'desc' },
    filterFields: ['projeto_id', 'status'],
  },

  // ---------------------------------------------------------------------------
  // OPERATIONAL CONTROL PLANE + OAUTH (modules/operational-control)
  // Recursos INTERNOS: o CRUD genérico NÃO os expõe. O acesso passa pelos
  // handlers dedicados de `operational-control.routes.ts` / `oauth/routes.ts`,
  // que aplicam identidade (OAuth ou sessão), RBAC operacional, allowlist de
  // workflows, idempotência, aprovação humana e auditoria.
  // ---------------------------------------------------------------------------
  operational_operations: {
    key: 'operational_operations',
    table: 'operational_operations',
    label: 'Operações operacionais',
    singular: 'Operação',
    labelFields: ['public_id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'public_id', label: 'Identificador', type: 'text' },
      { name: 'operation_type', label: 'Tipo', type: 'text' },
      { name: 'workflow_key', label: 'Workflow', type: 'text' },
      { name: 'status', label: 'Situação', type: 'text' },
      { name: 'requested_by', label: 'Solicitante', type: 'integer' },
      { name: 'parameters_hash', label: 'Hash dos parâmetros', type: 'text' },
      { name: 'parameters', label: 'Parâmetros', type: 'json' },
      { name: 'reason', label: 'Motivo', type: 'text' },
      { name: 'idempotency_key', label: 'Idempotência', type: 'text' },
      { name: 'requires_approval', label: 'Exige aprovação', type: 'boolean' },
      { name: 'requested_scopes', label: 'Escopos solicitados', type: 'text' },
      { name: 'expires_at', label: 'Expira em', type: 'datetime' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  operational_approvals: {
    key: 'operational_approvals',
    table: 'operational_approvals',
    label: 'Aprovações operacionais',
    singular: 'Aprovação',
    labelFields: ['id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'operation_id', label: 'Operação', type: 'integer' },
      { name: 'approved_by', label: 'Decidido por', type: 'integer' },
      { name: 'decision', label: 'Decisão', type: 'text' },
      { name: 'parameters_hash', label: 'Hash dos parâmetros', type: 'text' },
      { name: 'confirmation', label: 'Confirmação', type: 'text' },
      { name: 'reason', label: 'Motivo', type: 'text' },
      { name: 'consumed_at', label: 'Consumida em', type: 'datetime' },
      { name: 'decided_at', label: 'Decidido em', type: 'datetime' },
      { name: 'expires_at', label: 'Expira em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  operational_executions: {
    key: 'operational_executions',
    table: 'operational_executions',
    label: 'Execuções operacionais',
    singular: 'Execução',
    labelFields: ['public_id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'public_id', label: 'Identificador', type: 'text' },
      { name: 'operation_id', label: 'Operação', type: 'integer' },
      { name: 'github_run_id', label: 'Run ID', type: 'integer' },
      { name: 'workflow_key', label: 'Workflow', type: 'text' },
      { name: 'branch', label: 'Branch', type: 'text' },
      { name: 'status', label: 'Situação', type: 'text' },
      { name: 'conclusion', label: 'Conclusão', type: 'text' },
      { name: 'html_url', label: 'URL', type: 'text' },
      { name: 'started_at', label: 'Iniciado em', type: 'datetime' },
      { name: 'completed_at', label: 'Concluído em', type: 'datetime' },
      { name: 'last_checked_at', label: 'Última verificação', type: 'datetime' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  operational_audit_events: {
    key: 'operational_audit_events',
    table: 'operational_audit_events',
    label: 'Auditoria operacional',
    singular: 'Evento',
    labelFields: ['id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'operation_id', label: 'Operação', type: 'integer' },
      { name: 'actor_id', label: 'Ator', type: 'integer' },
      { name: 'event_type', label: 'Evento', type: 'text' },
      { name: 'payload', label: 'Payload', type: 'json' },
      { name: 'occurred_at', label: 'Ocorrido em', type: 'datetime' },
      { name: 'previous_hash', label: 'Hash anterior', type: 'text' },
      { name: 'event_hash', label: 'Hash do evento', type: 'text' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  oauth_clients: {
    key: 'oauth_clients',
    table: 'oauth_clients',
    label: 'Clientes OAuth',
    singular: 'Cliente',
    labelFields: ['nome'],
    internal: true,
    ops: READ_ONLY,
    fields: [
      { name: 'client_id', label: 'Client ID', type: 'text' },
      { name: 'nome', label: 'Nome', type: 'text' },
      { name: 'redirect_uris', label: 'Redirect URIs', type: 'text' },
      { name: 'scopes', label: 'Escopos', type: 'text' },
      { name: 'confidential', label: 'Confidencial', type: 'boolean' },
      { name: 'secret_hash', label: 'Secret (hash)', type: 'text' },
      { name: 'ativo', label: 'Ativo', type: 'boolean' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
      { name: 'atualizado_em', label: 'Atualizado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  oauth_consents: {
    key: 'oauth_consents',
    table: 'oauth_consents',
    label: 'Consentimentos OAuth',
    singular: 'Consentimento',
    labelFields: ['id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'usuario_id', label: 'Usuário', type: 'integer' },
      { name: 'client_id', label: 'Client ID', type: 'text' },
      { name: 'scope', label: 'Escopos', type: 'text' },
      { name: 'criado_em', label: 'Concedido em', type: 'datetime' },
      { name: 'expires_at', label: 'Expira em', type: 'datetime' },
      { name: 'revoked_at', label: 'Revogado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  oauth_authorization_codes: {
    key: 'oauth_authorization_codes',
    table: 'oauth_authorization_codes',
    label: 'Códigos OAuth',
    singular: 'Código',
    labelFields: ['id'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'code_hash', label: 'Hash', type: 'text' },
      { name: 'client_id', label: 'Client ID', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'integer' },
      { name: 'perfil', label: 'Perfil', type: 'text' },
      { name: 'redirect_uri', label: 'Redirect URI', type: 'text' },
      { name: 'scope', label: 'Escopos', type: 'text' },
      { name: 'code_challenge', label: 'Challenge', type: 'text' },
      { name: 'code_challenge_method', label: 'Método', type: 'text' },
      { name: 'expires_at', label: 'Expira em', type: 'datetime' },
      { name: 'consumed_at', label: 'Consumido em', type: 'datetime' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
  oauth_tokens: {
    key: 'oauth_tokens',
    table: 'oauth_tokens',
    label: 'Tokens OAuth',
    singular: 'Token',
    labelFields: ['jti'],
    internal: true,
    empresa: true,
    ops: READ_ONLY,
    fields: [
      { name: 'jti', label: 'JTI', type: 'text' },
      { name: 'client_id', label: 'Client ID', type: 'text' },
      { name: 'usuario_id', label: 'Usuário', type: 'integer' },
      { name: 'scope', label: 'Escopos', type: 'text' },
      { name: 'tipo', label: 'Tipo', type: 'text' },
      { name: 'parent_jti', label: 'JTI anterior', type: 'text' },
      { name: 'refresh_hash', label: 'Refresh (hash)', type: 'text' },
      { name: 'expires_at', label: 'Expira em', type: 'datetime' },
      { name: 'revoked_at', label: 'Revogado em', type: 'datetime' },
      { name: 'criado_em', label: 'Criado em', type: 'datetime' },
    ],
    orderBy: { field: 'id', dir: 'desc' },
  },
};

export function getResource(key: string): Resource | undefined {
  return Object.prototype.hasOwnProperty.call(RESOURCES, key) ? RESOURCES[key] : undefined;
}

/** Recurso exposto na API genérica (exclui os internos). */
export function getPublicResource(key: string): Resource | undefined {
  const r = getResource(key);
  return r && !r.internal ? r : undefined;
}

/**
 * Coluna de escopo multiempresa. Não é um campo do formulário: o usuário nunca
 * escolhe a empresa de um registro — o servidor carimba (ver empresa.ts). Ela
 * entra apenas como COLUNA, para que o store saiba selecioná-la, filtrá-la e
 * gravá-la.
 */
const EMPRESA_COLUMN: Field = {
  name: 'empresa_id',
  label: 'Empresa',
  type: 'integer',
  readonly: true,
  list: false,
  form: false,
};

/** Colunas reais do banco de um recurso (exclui campos virtuais). */
export function columnsOf(r: Resource): Field[] {
  const cols = r.fields.filter((f) => !f.virtual);
  if (r.empresa && !cols.some((f) => f.name === 'empresa_id')) cols.push(EMPRESA_COLUMN);
  return cols;
}

/**
 * Colunas de autenticação que existem no banco mas NÃO aparecem como campos do
 * recurso (segredos/tokens): o store aceita gravá-las via API interna, porém
 * elas jamais voltam em consultas (ver COLUNAS_SECRETAS no pgstore/memdb).
 */
export const COLUNAS_AUTENTICACAO = ['senha_hash', 'senha_historico', 'mfa_secret', 'mfa_backup_hashes', 'mfa_ultimo_passo', 'convite_token_hash', 'reset_token_hash', 'reset_expira_em', 'token_versao', 'senha_provisoria', 'acesso_certificado_em', 'acesso_certificado_por', 'acesso_certificado_obs', 'pode_consolidar'];

/** Campos que o usuário pode gravar (não virtuais, não somente leitura). */
export function writableFields(r: Resource): Field[] {
  return r.fields.filter((f) => !f.readonly && f.form !== false);
}

/** Versão pública (para o front) — sem dados de mock. */
export function publicMeta() {
  const out: Record<string, Omit<Resource, 'mock' | 'table'>> = {};
  for (const r of Object.values(RESOURCES)) {
    if (r.internal) continue;
    const { mock: _m, table: _t, ...rest } = r;
    out[r.key] = rest;
  }
  return out;
}
