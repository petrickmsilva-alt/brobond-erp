// ============================================================
// Integração com a loja virtual (WordPress + WooCommerce).
//
// Endpoints (todos exigem login; importar/empurrar estoque exigem permissão
// de criação/edição em Vendas):
//   GET  /api/marketplace/loja/status          — está configurada? a loja responde?
//   GET  /api/marketplace/loja/produtos        — diagnóstico: SKU do ERP x loja
//   POST /api/marketplace/loja/pedidos         — importa pedidos da loja → Vendas
//   POST /api/marketplace/loja/estoque         — empurra o saldo do ERP → loja
//
// Configuração (Render › Environment):
//   WOOCOMMERCE_URL  https://brobond.com.br      (sem /wp-json, sem barra final)
//   WOOCOMMERCE_CK   consumer key  (WooCommerce › Configurações › Avançado › API REST)
//   WOOCOMMERCE_CS   consumer secret
//   WOOCOMMERCE_EMPRESA_ID  id da única empresa autorizada a usar esta integração (obrigatório)
//   WOOCOMMERCE_STATUS   (opcional) status importado — padrão "processing"
//   WOOCOMMERCE_CANAL    (opcional) site_varejo | site_atacado — padrão site_varejo
//
// Regras de ouro desta integração:
//   • IDEMPOTENTE: o número do pedido da loja é gravado em
//     `vendas.pedido_cliente` como "WOO-<id>"; reimportar não duplica.
//   • NUNCA inventa cadastro: item sem SKU conhecido no ERP não entra no
//     pedido — volta em `pendentes` para o responsável decidir.
//   • Nenhuma falha da loja derruba o ERP: erros de rede/HTTP viram 502 com
//     mensagem em português dizendo o que conferir.
// ============================================================
import type { Request, Response } from 'express';
import { HttpError } from './errors';
import { empresaDoAtorAudit, type EscopoEmpresa } from './empresa';
import { checkAccess, escopoDe, getStore, validarReferenciasDeSaida, validarTamanhoNaGrade } from './services';
import { RESOURCES } from './resources';
import { currentUser } from './auth';
import { recalcularTotal } from './itens';
import { gradeVendavelDaEmpresa } from './estoqueCanonico';
import { normalizarOrigem } from './urlPublica';
import { validarUrlLoja } from './commerce/woocommerce/registry';
import { precoOficialDoErp, decidirPrecoItem } from './commerce/woocommerce/precoAutoridade';
import { registrarDivergenciasPreco, registrarMinimoAtacadoRejeitado } from './commerce/woocommerce/reconciliacao';
import { validarMinimoAtacado, minimoAtacado } from './commerce/woocommerce/precos';
import type { Row } from './store';

export type ConfigLoja = { url: string; ck: string; cs: string };

/** Lê a configuração da loja. `null` quando falta alguma variável. */
export function configLoja(): ConfigLoja | null {
  // O fluxo single-store precisa da mesma proteção SSRF/HTTPS do multi-store:
  // não enviar Basic Auth a localhost, IP privado ou HTTP em produção.
  let url = '';
  try {
    url = validarUrlLoja(process.env.WOOCOMMERCE_URL, 'RETAIL');
  } catch {
    return null;
  }
  const ck = String(process.env.WOOCOMMERCE_CK || '').trim();
  const cs = String(process.env.WOOCOMMERCE_CS || '').trim();
  if (!url || !ck || !cs) return null;
  return { url, ck, cs };
}

export function lojaConfigurada(): boolean {
  return configLoja() !== null;
}

/** A única integração WooCommerce deve pertencer explicitamente a um tenant. */
export function empresaVinculadaWoo(): number | null {
  const raw = String(process.env.WOOCOMMERCE_EMPRESA_ID || '').trim();
  const id = Number(raw);
  return raw && Number.isInteger(id) && id > 0 ? id : null;
}

function exigirEscopoWoo(actor: ReturnType<typeof currentUser>): EscopoEmpresa {
  const escopo = escopoDe(actor);
  const empresa = empresaVinculadaWoo();
  if (!empresa) {
    throw new HttpError(409, 'A integração WooCommerce está desabilitada até ser vinculada explicitamente a uma empresa (WOOCOMMERCE_EMPRESA_ID).');
  }
  if (escopo.empresaId !== empresa) throw new HttpError(404, 'Integração não encontrada.');
  return { ...escopo, empresaId: empresa, consolidado: false };
}

/** Status dos pedidos importados (WooCommerce: pending, processing, on-hold, completed…). */
function statusImportacao(): string {
  return String(process.env.WOOCOMMERCE_STATUS || 'processing').trim() || 'processing';
}

/** Canal lançado nas vendas importadas: varejo (padrão) ou atacado. */
function canalLoja(): 'site_varejo' | 'site_atacado' {
  return String(process.env.WOOCOMMERCE_CANAL || '').trim() === 'site_atacado' ? 'site_atacado' : 'site_varejo';
}

/** Endereço da loja para montar links (mesmo sem API configurada). */
export function urlLoja(): string {
  try {
    return validarUrlLoja(process.env.WOOCOMMERCE_URL, 'RETAIL');
  } catch {
    return '';
  }
}

const TIMEOUT_MS = Number(process.env.WOOCOMMERCE_TIMEOUT_MS) || 20_000;

/** Chamada autenticada à REST API do WooCommerce (v3, Basic Auth sobre HTTPS). */
export async function wooFetch(cfg: ConfigLoja, caminho: string, init: Parameters<typeof fetch>[1] = {}): Promise<any> {
  const auth = Buffer.from(`${cfg.ck}:${cfg.cs}`).toString('base64');
  let resp: globalThis.Response;
  try {
    resp = await fetch(`${cfg.url}/wp-json/wc/v3${caminho}`, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...((init.headers as Record<string, string>) || {}),
      },
    });
  } catch {
    throw new HttpError(
      502,
      'Não foi possível falar com a loja. Verifique a configuração e a conectividade.'
    );
  }
  const texto = await resp.text();
  if (!resp.ok) {
    // Nunca propagar o corpo remoto: pode conter tokens, PII ou dados do pedido.
    const detalhe = '';
    if (resp.status === 401 || resp.status === 403) {
      throw new HttpError(
        502,
        'A loja recusou as credenciais. Confira WOOCOMMERCE_CK/WOOCOMMERCE_CS em WooCommerce › Configurações › Avançado › API REST (a chave precisa ter permissão de leitura/escrita). ' +
          detalhe
      );
    }
    if (resp.status === 404) {
      throw new HttpError(502, `A REST API não foi encontrada em ${cfg.url}/wp-json/wc/v3 — o WooCommerce está ativo no site? ${detalhe}`);
    }
    throw new HttpError(502, `A loja respondeu ${resp.status}. ${detalhe}`);
  }
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

function exigirPermissaoVenda(req: Request, op: 'create' | 'update'): ReturnType<typeof currentUser> {
  const actor = currentUser(req);
  checkAccess(RESOURCES.vendas, actor, op);
  // Sincronizar a loja mexe no cadastro de terceiros (clientes) e no saldo
  // publicado no site: é ação de gestão, não de balcão.
  if (actor.perfil !== 'admin' && actor.perfil !== 'gerente') {
    throw new HttpError(403, 'Apenas gerentes e administradores sincronizam a loja.');
  }
  return actor;
}

function exigirConfigurada(): ConfigLoja {
  const cfg = configLoja();
  if (!cfg) {
    throw new HttpError(
      409,
      'A loja não está configurada neste servidor. Defina WOOCOMMERCE_URL, WOOCOMMERCE_CK e WOOCOMMERCE_CS (Render › Environment) e reinicie.'
    );
  }
  return cfg;
}

function garantirLeituraCompleta(nome: string, ...resultados: { rows: unknown[]; total: number }[]): void {
  if (resultados.some((r) => r.total > r.rows.length)) throw new HttpError(409, `A integração da loja encontrou mais registros de ${nome} que o limite seguro. Nenhuma sincronização parcial foi feita.`);
}

// ----------------------------------------------------------------------------
// Status / diagnóstico
// ----------------------------------------------------------------------------

/** GET /api/marketplace/loja/status — configuração + teste de conexão (?testar=1). */
export async function statusLoja(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(RESOURCES.vendas, actor, 'read');
  // R-1 (Fase 4.3): a integração e a URL da loja são gestão, como a sincronização (gerente e admin).
  if (actor.perfil !== 'admin' && actor.perfil !== 'gerente') {
    throw new HttpError(403, 'Apenas gerentes e administradores consultam a integração com a loja.');
  }
  exigirEscopoWoo(actor);
  const cfg = configLoja();
  if (!cfg) {
    res.json({ configurado: false, url: urlLoja() || null, status_pedidos: statusImportacao(), canal: canalLoja() });
    return;
  }
  const saida: Record<string, unknown> = {
    configurado: true,
    url: cfg.url,
    status_pedidos: statusImportacao(),
    canal: canalLoja(),
  };
  if (req.query.testar === '1') {
    try {
      const pedidos = await wooFetch(cfg, '/orders?per_page=1');
      saida.conexao = { ok: true, respondeu: Array.isArray(pedidos) };
    } catch (e: any) {
      // Só mensagem de domínio: erro bruto pode carregar URL com credenciais ou corpo remoto.
      saida.conexao = { ok: false, erro: e instanceof HttpError ? e.message : 'Falha de conexão com a loja.' };
    }
  }
  res.json(saida);
}

/**
 * GET /api/marketplace/loja/produtos — casamento SKU do ERP x loja.
 * É o relatório que responde "por que o pedido não entrou?": mostra o saldo do
 * ERP, se o SKU existe na loja e quantas variações a loja tem para ele.
 */
export async function produtosLoja(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(RESOURCES.produtos, actor, 'read');
  const escopo = exigirEscopoWoo(actor);
  const s = getStore();
  const [produtosR, estoqueVendavel, tamanhosR] = await Promise.all([
    s.list(RESOURCES.produtos, { page: 1, pageSize: 20000, sort: 'sku', dir: 'asc', filter: { empresa_id: escopo.empresaId } }),
    gradeVendavelDaEmpresa(escopo),
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 20000, sort: 'ordem', dir: 'asc' }),
  ]);
  garantirLeituraCompleta('produtos e tamanhos', produtosR, tamanhosR);
  await validarReferenciasDeSaida(RESOURCES.produtos, produtosR.rows, escopo);
  const tamanhoPorId = new Map<number, string>(tamanhosR.rows.map((t) => [Number(t.id), String(t.codigo || '').toUpperCase()]));
  const linhasPorProduto = new Map<number, typeof estoqueVendavel>();
  for (const linha of estoqueVendavel) {
    const linhas = linhasPorProduto.get(linha.produto_id) ?? [];
    linhas.push(linha);
    linhasPorProduto.set(linha.produto_id, linhas);
  }
  const saldoPorProduto = new Map<number, number>();
  for (const [produtoId, linhas] of linhasPorProduto) {
    saldoPorProduto.set(produtoId, linhas.reduce((total, linha) => total + linha.disponivel, 0));
  }

  const cfg = configLoja();
  const naLoja = new Map<string, { id: number; tipo: string; permalink?: string }>();
  if (cfg) {
    try {
      for (let pagina = 1; pagina <= 10; pagina++) {
        const produtos = await wooFetch(cfg, `/products?per_page=100&page=${pagina}&status=publish`);
        if (!Array.isArray(produtos) || !produtos.length) break;
        for (const p of produtos) {
          const sku = String(p.sku || '')
            .trim()
            .toUpperCase();
          if (sku)
            naLoja.set(sku, {
              id: Number(p.id),
              tipo: String(p.type || 'simple'),
              permalink: p.permalink ? String(p.permalink) : undefined,
            });
        }
        if (produtos.length < 100) break;
      }
    } catch {
      /* diagnóstico segue sem a loja */
    }
  }

  const itens = produtosR.rows
    .filter((p) => p.ativo !== false)
    .map((p) => {
      const sku = String(p.sku || '')
        .trim()
        .toUpperCase();
      const encontrado = sku ? naLoja.get(sku) : undefined;
      const produtoEstoqueId = p.produto_pai_id ? Number(p.produto_pai_id) : Number(p.id);
      const tamanhoVariacaoId = p.variacao_tamanho_id ? Number(p.variacao_tamanho_id) : null;
      const linhasVendaveis = (linhasPorProduto.get(produtoEstoqueId) ?? []).filter((linha) =>
        linha.disponivel > 0 &&
        (tamanhoVariacaoId === null || linha.tamanho_id === tamanhoVariacaoId)
      );
      return {
        sku,
        nome: String(p.nome || ''),
        exibir_site: p.exibir_site !== false,
        saldo: linhasVendaveis.reduce((total, linha) => total + linha.disponivel, 0),
        preco_venda: Number(p.preco_venda || 0),
        preco_atacado: Number(p.preco_atacado || 0),
        na_loja: encontrado ? { id: encontrado.id, tipo: encontrado.tipo, url: encontrado.permalink || null } : null,
        tamanhos: [
          ...new Set(
            linhasVendaveis
              .filter((linha) => linha.tamanho_id !== null)
              .map((linha) => tamanhoPorId.get(Number(linha.tamanho_id)))
              .filter(Boolean)
          ),
        ],
      };
    });

  res.json({
    loja_configurada: Boolean(cfg),
    url: cfg?.url || null,
    total_erp: itens.length,
    sem_sku_na_loja: itens.filter((i) => i.exibir_site && !i.na_loja).length,
    produtos: itens,
  });
}

// ----------------------------------------------------------------------------
// Importação de pedidos
// ----------------------------------------------------------------------------

type LinhaWoo = {
  sku?: string;
  name?: string;
  quantity?: number;
  price?: number;
  total?: string;
  meta_data?: { key?: string; value?: unknown }[];
};
type PedidoWoo = {
  id?: number;
  number?: string;
  status?: string;
  date_created?: string;
  total?: string;
  shipping_total?: string;
  discount_total?: string;
  payment_method_title?: string;
  customer_note?: string;
  billing?: { first_name?: string; last_name?: string; email?: string; phone?: string; cpf?: string; cnpj?: string };
  line_items?: LinhaWoo[];
};

/** Tamanho vindo da variação (meta_data do item: pa_tamanho, Tamanho, tamanho…). */
function extrairTamanho(linha: LinhaWoo): string {
  for (const m of linha.meta_data || []) {
    const chave = String(m?.key || '').toLowerCase();
    if (!chave) continue;
    if (chave === 'tamanho' || chave === 'pa_tamanho' || chave.endsWith('_tamanho') || chave.endsWith('-tamanho')) {
      return String(m?.value ?? '')
        .trim()
        .toUpperCase();
    }
  }
  return '';
}

/** Texto do item em `pendentes`: identifica o produto mesmo sem SKU. */
function rotuloLinha(linha: LinhaWoo): string {
  return String(linha?.name || linha?.sku || 'item sem nome').trim();
}

/**
 * POST /api/marketplace/loja/pedidos — importa pedidos da loja como Vendas.
 * Body opcional: { dias?: number, status?: string, limite?: number }
 */
export async function importarPedidosLoja(req: Request, res: Response) {
  const actor = exigirPermissaoVenda(req, 'create');
  const escopo = exigirEscopoWoo(actor);
  const cfg = exigirConfigurada();
  const s = getStore();

  const dias = Math.min(90, Math.max(1, Number(req.body?.dias) || 7));
  const status = String(req.body?.status || statusImportacao()).trim() || 'processing';
  const limite = Math.min(200, Math.max(1, Number(req.body?.limite) || 50));
  const depois = new Date(Date.now() - dias * 86400_000).toISOString();

  const pedidos: PedidoWoo[] =
    (await wooFetch(
      cfg,
      `/orders?status=${encodeURIComponent(status)}&after=${encodeURIComponent(depois)}&per_page=${limite}&orderby=date&order=desc`
    )) || [];

  const [produtosR, tamanhosR, estoqueVendavel] = await Promise.all([
    s.list(RESOURCES.produtos, { page: 1, pageSize: 20000, filter: { empresa_id: escopo.empresaId } }),
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 20000, sort: 'ordem', dir: 'asc' }),
    gradeVendavelDaEmpresa(escopo),
  ]);
  garantirLeituraCompleta('produtos e tamanhos', produtosR, tamanhosR);
  await validarReferenciasDeSaida(RESOURCES.produtos, produtosR.rows, escopo);
  const produtoPorSku = new Map<string, Row>();
  for (const p of produtosR.rows) {
    const sku = String(p.sku || '')
      .trim()
      .toUpperCase();
    if (sku && produtoPorSku.has(sku)) throw new HttpError(409, 'Há SKUs duplicados nesta empresa. A importação WooCommerce foi bloqueada para não associar o pedido ao produto errado.');
    if (sku) produtoPorSku.set(sku, p);
  }
  const tamanhos = tamanhosR.rows;
  const tamanhoPorCodigo = new Map<string, Row>();
  for (const t of tamanhos) {
    const codigo = String(t.codigo || '').trim().toUpperCase();
    if (codigo && tamanhoPorCodigo.has(codigo)) throw new HttpError(409, 'Há códigos de tamanho duplicados. A importação WooCommerce foi bloqueada.');
    if (codigo) tamanhoPorCodigo.set(codigo, t);
  }
  const primeiroTamanhoComSaldo = (produto: Row): number | null => {
    const produtoEstoqueId = produto.produto_pai_id ? Number(produto.produto_pai_id) : Number(produto.id);
    const tamanhoVariacao = produto.variacao_tamanho_id ? Number(produto.variacao_tamanho_id) : null;
    const comSaldo = estoqueVendavel.find((linha) =>
      linha.produto_id === produtoEstoqueId &&
      linha.disponivel > 0 &&
      (tamanhoVariacao === null || linha.tamanho_id === tamanhoVariacao)
    );
    return comSaldo?.tamanho_id ?? null;
  };

  const canal = canalLoja();
  const importados: { pedido: string; venda_id: number; total: number }[] = [];
  const ignorados: string[] = [];
  const pendentes: { pedido: string; motivo: string; itens: string[] }[] = [];

  for (const pedido of pedidos) {
    const numero = String(pedido.number ?? pedido.id ?? '').trim();
    const referencia = `WOO-${pedido.id ?? numero}`;
    const jaExiste = await s.findOneWhere(RESOURCES.vendas, { empresa_id: escopo.empresaId, pedido_cliente: referencia });
    if (jaExiste) {
      ignorados.push(numero || referencia); // idempotência: nunca duplica
      continue;
    }

    const itensResolvidos: { produto: Row; tamanhoId: number; quantidade: number; preco: number; precoRemoto: number | null }[] = [];
    const itensPendentes: string[] = [];
    const divergenciasPreco: { produto_id: number; sku: string; preco_erp: number; preco_remoto: number; motivo: string }[] = [];
    const rejeitadosMinimo: { produto_id: number; sku: string; quantidade: number; minimo: number }[] = [];
    for (const linha of pedido.line_items || []) {
      const sku = String(linha.sku || '')
        .trim()
        .toUpperCase();
      const produto = sku ? produtoPorSku.get(sku) : undefined;
      if (!produto) {
        itensPendentes.push(`${rotuloLinha(linha)}${sku ? ` (SKU ${sku})` : ' (sem SKU)'}`);
        continue;
      }
      const pedidoTamanho = extrairTamanho(linha);
      const tamanho = pedidoTamanho ? tamanhoPorCodigo.get(pedidoTamanho) : undefined;
      const tamanhoId = tamanho ? Number(tamanho.id) : (primeiroTamanhoComSaldo(produto) ?? Number(tamanhos[0]?.id ?? 0));
      if (!tamanhoId) {
        itensPendentes.push(`${rotuloLinha(linha)} (sem tamanho no ERP)`);
        continue;
      }
      await validarTamanhoNaGrade(Number(produto.id), tamanhoId, undefined, escopo);
      const quantidade = Math.max(1, Math.trunc(Number(linha.quantity) || 1));
      // ENFORCEMENT da quantidade mínima de atacado (A06-11) no caminho legado.
      const storeLegado = canal === 'site_atacado' ? 'WHOLESALE' : 'RETAIL';
      const bloqueioMinimo = validarMinimoAtacado(storeLegado, produto, quantidade, null);
      if (bloqueioMinimo) {
        rejeitadosMinimo.push({ produto_id: Number(produto.id), sku: String(produto.sku || ''), quantidade, minimo: minimoAtacado(produto) });
        itensPendentes.push(`${rotuloLinha(linha)} (${bloqueioMinimo})`);
        continue;
      }
      // A AUTORIDADE do preço é o ERP (mesma política do Multi-Store, A06-01).
      // O valor recebido da loja é evidência: nunca substitui silenciosamente o
      // preço oficial do catálogo.
      const precoInformado = Number(linha.price);
      const totalLinha = Number(String(linha.total ?? '').replace(',', '.'));
      const precoRemoto =
        Number.isFinite(precoInformado) && precoInformado > 0
          ? precoInformado
          : Number.isFinite(totalLinha) && totalLinha > 0
            ? Math.round((totalLinha / quantidade) * 100) / 100
            : null;
      const fonte = canal === 'site_atacado' ? 'preco_atacado' : 'preco_venda';
      const { preco: precoErp } = await precoOficialDoErp(escopo.empresaId, produto, canal === 'site_atacado' ? 'WHOLESALE' : 'RETAIL', undefined, quantidade);
      const desfecho = decidirPrecoItem({ precoErp, fonte, precoRemoto });
      if (desfecho.preco <= 0) {
        itensPendentes.push(`${rotuloLinha(linha)} (produto sem ${fonte} válido no ERP)`);
        continue;
      }
      if (desfecho.divergente && desfecho.preco_remoto != null) {
        divergenciasPreco.push({
          produto_id: Number(produto.id),
          sku: String(produto.sku || ''),
          preco_erp: desfecho.preco_erp,
          preco_remoto: desfecho.preco_remoto,
          motivo: desfecho.motivo ?? 'Preço remoto divergente do ERP.',
        });
      }
      itensResolvidos.push({ produto, tamanhoId, quantidade, preco: desfecho.preco, precoRemoto: desfecho.preco_remoto });
    }

    if (!itensResolvidos.length) {
      pendentes.push({ pedido: numero || referencia, motivo: 'nenhum item com SKU cadastrado no ERP', itens: itensPendentes });
      continue;
    }

    try {
      const criado = await s.transaction(async (tx) => {
        const billing = pedido.billing || {};
        const email = String(billing.email || '')
          .trim()
          .toLowerCase();
        const nome =
          [billing.first_name, billing.last_name].filter(Boolean).join(' ').trim() || email || `Cliente loja ${numero || referencia}`;
        let cliente = email ? await s.findOneWhere(RESOURCES.clientes, { email, empresa_id: escopo.empresaId }, tx) : null;
        if (!cliente) cliente = await s.findOneWhere(RESOURCES.clientes, { nome, empresa_id: escopo.empresaId }, tx);
        if (!cliente) {
          cliente = await s.insert(
            RESOURCES.clientes,
            {
              empresa_id: escopo.empresaId,
              nome,
              email: email || null,
              telefone: billing.phone ? String(billing.phone) : null,
              tipo: canal === 'site_atacado' ? 'atacadista' : 'varejo',
              ativo: true,
            },
            tx
          );
        }
        const venda = await s.insert(
          RESOURCES.vendas,
          {
            empresa_id: escopo.empresaId,
            cliente_id: Number(cliente.id),
            data: String(pedido.date_created || new Date().toISOString()).slice(0, 10),
            // "Cotação / Pedido do site": entra para conferência, não baixa estoque.
            status: 'cotacao',
            canal_venda: canal,
            pedido_cliente: referencia,
            frete: Math.max(0, Number(pedido.shipping_total || 0)),
            desconto: Math.max(0, Number(pedido.discount_total || 0)),
            condicao_pagamento: pedido.payment_method_title ? String(pedido.payment_method_title) : null,
            fin_status: 'a_receber',
            observacoes: [
              `Pedido importado da loja (${cfg.url}) — nº ${numero || referencia}`,
              pedido.customer_note ? `Observação do cliente: ${String(pedido.customer_note).trim()}` : null,
              itensPendentes.length ? `Itens NÃO importados (conferir cadastro de SKU): ${itensPendentes.join('; ')}` : null,
              divergenciasPreco.length
                ? `Preço remoto divergente do ERP (prevaleceu o ERP): ${divergenciasPreco
                    .map((d) => `${d.sku || d.produto_id} remoto ${d.preco_remoto.toFixed(2)} × ERP ${d.preco_erp.toFixed(2)}`)
                    .join('; ')}`
                : null,
            ]
              .filter(Boolean)
              .join('\n'),
          },
          tx
        );
        for (const item of itensResolvidos) {
          await s.insert(
            RESOURCES.itens_venda,
            {
              empresa_id: escopo.empresaId,
              venda_id: Number(venda.id),
              produto_id: Number(item.produto.id),
              tamanho_id: item.tamanhoId,
              quantidade: item.quantidade,
              preco_unitario: item.preco,
              // EVIDÊNCIA: preço recebido da loja preservado; a autoridade do
              // preço gravado é o ERP (A06-01).
              preco_externo_recebido: item.precoRemoto,
              desconto_pct: 0,
              subtotal: Math.round(item.quantidade * item.preco * 100) / 100,
            },
            tx
          );
        }
        const total = await recalcularTotal('venda', Number(venda.id), tx);
        return { vendaId: Number(venda.id), total };
      });
      importados.push({ pedido: numero || referencia, venda_id: criado.vendaId, total: criado.total });
      if (divergenciasPreco.length) {
        const storeKey = canal === 'site_atacado' ? 'WHOLESALE' : 'RETAIL';
        await registrarDivergenciasPreco(escopo.empresaId, storeKey, divergenciasPreco, referencia).catch(() => undefined);
      }
      if (rejeitadosMinimo.length) {
        // A06-11: pedido de atacado abaixo do mínimo — a venda é gravada com os
        // itens elegíveis, mas a REJEIÇÃO fica registrada para conferência.
        const storeKey = canal === 'site_atacado' ? 'WHOLESALE' : 'RETAIL';
        await registrarMinimoAtacadoRejeitado(escopo.empresaId, storeKey, rejeitadosMinimo, referencia).catch(() => undefined);
      }
      if (itensPendentes.length) {
        pendentes.push({ pedido: numero || referencia, motivo: 'itens sem SKU no ERP ficaram de fora', itens: itensPendentes });
      }
    } catch (e: any) {
      pendentes.push({ pedido: numero || referencia, motivo: e?.message || 'falha ao gravar o pedido', itens: itensPendentes });
    }
  }

  await s
    .audit({
      usuario_id: actor.id,
      usuario: actor.name,
      acao: 'importar',
      recurso: 'marketplace',
      registro_id: null,
      descricao: `Importação da loja (${cfg.url}, status ${status}, ${dias} dias): ${importados.length} pedido(s) novo(s), ${ignorados.length} já importado(s), ${pendentes.length} pendente(s)`,
      dados: { origem: 'woocommerce', status, dias, importados, ignorados, pendentes },
      empresa_id: empresaDoAtorAudit(actor),
    })
    .catch(() => undefined);

  res.json({
    ok: true,
    loja: cfg.url,
    status,
    dias,
    importados,
    ignorados,
    pendentes,
    total_encontrados: pedidos.length,
  });
}

// ----------------------------------------------------------------------------
// Estoque: ERP → loja
// ----------------------------------------------------------------------------

/** Chaves de SKU aceitas para casar um item da loja com o ERP. */
function chavesSku(skuProduto: string, codigoTamanho: string): string[] {
  const base = String(skuProduto || '')
    .trim()
    .toUpperCase();
  const tam = String(codigoTamanho || '')
    .trim()
    .toUpperCase();
  if (!base) return [];
  return [base, tam ? `${base}-${tam}` : '', tam ? `${base} ${tam}` : '', tam ? `${base}/${tam}` : ''].filter(Boolean);
}

/**
 * POST /api/marketplace/loja/estoque — empurra o saldo do ERP para a loja.
 *
 * Só envia produtos com `exibir_site` (e ativos). Variações são casadas por SKU
 * exato e, na falta dele, por "<SKU>-<TAMANHO>" (convenção da loja). O que não
 * for encontrado volta em `nao_encontrados` — nunca inventamos produto na loja.
 */
export async function sincronizarEstoqueLoja(req: Request, res: Response) {
  const actor = exigirPermissaoVenda(req, 'update');
  const escopo = exigirEscopoWoo(actor);
  exigirConfigurada();
  const saida = await enviarEstoqueLojaInterno(escopo, { id: actor.id || null, name: actor.name });
  res.json(saida);
}

/**
 * NÚCLEO de envio de estoque para o WooCommerce — compartilhado pela rota e
 * pelo outbox do Commerce (fila `sincronizacao`, retry com backoff). Lê o
 * estoque CANÔNICO e publica o saldo nos produtos do site; o site nunca vira
 * fonte de estoque.
 */
export async function enviarEstoqueLojaInterno(escopo: EscopoEmpresa, actor: { id: number | null; name: string }) {
  const cfg = exigirConfigurada();
  if (!empresaVinculadaWoo() || empresaVinculadaWoo() !== escopo.empresaId) throw new HttpError(409, 'A integração WooCommerce não está vinculada a esta empresa.');
  const s = getStore();

  const [produtosR, tamanhosR] = await Promise.all([
    s.list(RESOURCES.produtos, { page: 1, pageSize: 20000, filter: { empresa_id: escopo.empresaId } }),
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 20000, sort: 'ordem', dir: 'asc' }),
  ]);
  garantirLeituraCompleta('produtos e tamanhos', produtosR, tamanhosR);
  await validarReferenciasDeSaida(RESOURCES.produtos, produtosR.rows, escopo);
  // Import dinâmico evita ciclo de módulos (commerce/catalogo ↔ loja).

  const skusAtivos = new Set<string>();
  for (const p of produtosR.rows) {
    if (p.ativo === false || p.exibir_site === false) continue;
    const sku = String(p.sku || '').trim().toUpperCase();
    if (sku && skusAtivos.has(sku)) throw new HttpError(409, 'Há SKUs ativos duplicados nesta empresa. A sincronização foi bloqueada para evitar atualizar o produto errado.');
    if (sku) skusAtivos.add(sku);
  }

  // ESTOQUE VENDÁVEL, não físico: a fonte é o MESMO motor canônico de
  // disponibilidade do faturamento (físico − reservas − empenhos − bloqueios,
  // pelo melhor local de saída). O caminho legado NÃO recalcula estoque por
  // conta própria — publicar o físico cru disponibilizaria peça já
  // comprometida (A06-02) e a variação era consultada no filho em vez do
  // pai+tamanho (A06-04).
  const saldoProduto = new Map<number, number>();
  const saldoProdutoTamanho = new Map<number, Map<string, number>>();
  const fisicoProduto = new Map<number, number>();
  const codigoTamanhoPorId = new Map<number, string>(
    tamanhosR.rows.map((t) => [Number(t.id), String(t.codigo || '').trim().toUpperCase()])
  );
  const estoqueVendavel = await gradeVendavelDaEmpresa(escopo);
  const gradePorProduto = new Map<number, typeof estoqueVendavel>();
  for (const linha of estoqueVendavel) {
    const linhas = gradePorProduto.get(linha.produto_id) ?? [];
    linhas.push(linha);
    gradePorProduto.set(linha.produto_id, linhas);
  }
  for (const p of produtosR.rows) {
    if (p.ativo === false || p.exibir_site === false) continue;
    const pid = Number(p.id);
    const paiId = p.produto_pai_id ? Number(p.produto_pai_id) : null;
    const tamanhoVariacao = p.variacao_tamanho_id ? Number(p.variacao_tamanho_id) : null;
    // Variação: o saldo pertence ao PAI + tamanho, nunca à linha filha.
    // A grade inteira é consultada uma vez e reutilizada por todas as SKUs.
    const produtoEstoqueId = paiId && tamanhoVariacao ? paiId : pid;
    const linhas = (gradePorProduto.get(produtoEstoqueId) ?? []).filter(
      (linha) => !paiId || !tamanhoVariacao || linha.tamanho_id === tamanhoVariacao
    );
    let totalDisponivel = 0;
    let totalFisico = 0;
    const porTam = new Map<string, number>();
    for (const linha of linhas) {
      const disponivel = Math.max(0, Math.trunc(Number(linha.disponivel || 0)));
      totalDisponivel += disponivel;
      totalFisico += Math.max(0, Math.trunc(Number(linha.fisico || 0)));
      if (!paiId && linha.tamanho_id !== null) {
        const codigo = codigoTamanhoPorId.get(Number(linha.tamanho_id));
        if (codigo) porTam.set(codigo, disponivel);
      }
    }
    saldoProduto.set(pid, totalDisponivel);
    fisicoProduto.set(pid, totalFisico);
    if (!paiId && porTam.size) saldoProdutoTamanho.set(pid, porTam);
  }

  // Índice do ERP: SKU (e SKU-TAMANHO) → disponível vendável
  const indice = new Map<string, number>();
  for (const p of produtosR.rows) {
    if (p.ativo === false || p.exibir_site === false) continue;
    const pid = Number(p.id);
    const porTam = saldoProdutoTamanho.get(pid);
    if (porTam?.size) {
      for (const [codigo, qtd] of porTam) for (const chave of chavesSku(String(p.sku || ''), codigo)) indice.set(chave, qtd);
    }
    for (const chave of chavesSku(String(p.sku || ''), '')) if (!indice.has(chave)) indice.set(chave, saldoProduto.get(pid) || 0);
  }
  // Divergências de sincronização: produto com físico mas sem disponível
  // vendável (100% comprometido) — publicado como 0, nunca como físico.
  const divergencias: { sku: string; fisico: number; disponivel: number }[] = [];
  for (const p of produtosR.rows) {
    if (p.ativo === false || p.exibir_site === false) continue;
    const pid = Number(p.id);
    const fisico = fisicoProduto.get(pid) || 0;
    const disponivel = saldoProduto.get(pid) || 0;
    if (fisico > 0 && disponivel <= 0) divergencias.push({ sku: String(p.sku || pid), fisico, disponivel });
  }

  const atualizados: { sku: string; saldo: number; onde: string }[] = [];
  const naoEncontrados = new Set(skusAtivos);
  const conferirLote = (resposta: any, esperado: { id: number }[]) => {
    if (!Array.isArray(resposta?.update) || resposta.update.length !== esperado.length || resposta.update.some((item: any) => item?.error || !esperado.some((e) => Number(e.id) === Number(item?.id))) || new Set(resposta.update.map((item: any) => Number(item?.id))).size !== esperado.length)
      throw new HttpError(502, 'A loja não confirmou todas as atualizações de estoque do lote.');
  };
  const atualizacoesSimples: { id: number; stock_quantity: number; manage_stock: boolean }[] = [];

  for (let pagina = 1; pagina <= 10; pagina++) {
    const produtos = await wooFetch(cfg, `/products?per_page=100&page=${pagina}&status=publish`);
    if (!Array.isArray(produtos)) throw new HttpError(502, 'Resposta de produtos inválida.');
    if (!produtos.length) break;

    for (const p of produtos) {
      const sku = String(p.sku || '')
        .trim()
        .toUpperCase();
      if (p.type === 'variable') {
        for (let paginaVariacoes = 1; paginaVariacoes <= 10; paginaVariacoes++) {
          const variacoes = await wooFetch(cfg, `/products/${Number(p.id)}/variations?per_page=100&page=${paginaVariacoes}`);
          if (!Array.isArray(variacoes)) throw new HttpError(502, 'Resposta de variações inválida.');
          if (!variacoes.length) break;
          const update: { id: number; stock_quantity: number; manage_stock: boolean }[] = [];
          const confirmados: { sku: string; saldo: number; onde: string }[] = [];
          for (const v of variacoes) {
            const vsku = String(v.sku || '').trim().toUpperCase();
            const chaves = [vsku, sku && vsku ? `${sku}-${vsku}` : ''].filter(Boolean);
            const saldo = chaves.map((c) => indice.get(c)).find((q) => typeof q === 'number');
            if (typeof saldo === 'number') {
              update.push({ id: Number(v.id), stock_quantity: Math.max(0, Math.trunc(saldo)), manage_stock: true });
              confirmados.push({ sku: vsku || sku, saldo, onde: `variação ${v.id} do produto ${p.id}` });
            }
          }
          if (update.length) {
            const resultado = await wooFetch(cfg, `/products/${Number(p.id)}/variations/batch`, { method: 'POST', body: JSON.stringify({ update }) });
            conferirLote(resultado, update);
            atualizados.push(...confirmados); naoEncontrados.delete(sku);
          }
          if (variacoes.length < 100) break;
          if (paginaVariacoes === 10) throw new HttpError(409, 'Limite de paginação de variações atingido; sincronização incompleta.');
        }
      } else if (sku && indice.has(sku)) {
        atualizacoesSimples.push({ id: Number(p.id), stock_quantity: Math.max(0, Math.trunc(indice.get(sku)!)), manage_stock: true });
        atualizados.push({ sku, saldo: indice.get(sku)!, onde: `produto ${p.id}` });
        naoEncontrados.delete(sku);
      }
    }
    if (produtos.length < 100) break;
    if (pagina === 10) throw new HttpError(409, 'Limite de paginação de produtos atingido; sincronização incompleta.');
  }

  // Produtos simples em lote (até 100 por chamada)
  for (let i = 0; i < atualizacoesSimples.length; i += 100) {
    const lote = atualizacoesSimples.slice(i, i + 100);
    const resposta = await wooFetch(cfg, '/products/batch', { method: 'POST', body: JSON.stringify({ update: lote }) });
    conferirLote(resposta, lote);
  }

  await s
    .audit({
      usuario_id: actor.id,
      usuario: actor.name,
      acao: 'importar',
      recurso: 'marketplace',
      registro_id: null,
      descricao: `Estoque enviado para a loja (${cfg.url}): ${atualizados.length} SKU(s) atualizado(s), ${naoEncontrados.size} sem correspondência`,
      dados: { origem: 'woocommerce', atualizados: atualizados.length, nao_encontrados: [...naoEncontrados], divergencias },
      // Escopo explícito do chamador: a rota usa o do ator; o outbox usa o da
      // empresa da fila — nunca a empresa "padrão" implícita.
      empresa_id: escopo.empresaId,
    });

  return {
    ok: true,
    loja: cfg.url,
    atualizados,
    total_atualizados: atualizados.length,
    nao_encontrados: [...naoEncontrados],
    divergencias,
  };
}
