import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from './errors';
import { ipDoRequisitante } from './security';
import { assertRegistroDaEmpresaParaEscrita, buscarRegistroDaEmpresa, clienteNaCarteira, clienteNaCarteiraVigente, empresaDoRegistroAudit, escopoDeSistema, idCarteiraDoEscopo } from './empresa';
import { RESOURCES } from './resources';
import { escopoDe, getStore } from './services';
import { labelOf, type Row } from './store';
import { attachImages } from './uploads';
import { normalizarOrigem, urlBasePublicaAsync } from './urlPublica';
import { diaISO } from './utils';
import { registrarTransicaoStatus, validarTransicao } from './omsEstado';
import { resolverPrecoComercial } from './commerce/motorPrecos';

const RATE_LIMIT = 60;
const JANELA_MS = 10 * 60 * 1000;
const ips = new Map<string, { count: number; desde: number }>();

export function rateLimitPortal(req: Request, res: Response, next: () => void) {
  const ip = ipDoRequisitante(req);
  const agora = Date.now();
  let b = ips.get(ip);
  if (!b || agora - b.desde > JANELA_MS) b = { count: 0, desde: agora };
  b.count++;
  if (b.count > RATE_LIMIT) {
    res.setHeader('Retry-After', String(Math.ceil((JANELA_MS - (agora - b.desde)) / 1000)));
    return res.status(429).json({ error: 'Muitas solicitações. Tente novamente em alguns minutos.' });
  }
  ips.set(ip, b);
  if (ips.size > 5000) for (const [k, v] of ips) if (agora - v.desde > JANELA_MS) ips.delete(k);
  next();
}

export function hashDocumento(documento: string): string {
  return createHash('sha256').update(documento.replace(/\D/g, '')).digest('hex').slice(0, 32);
}
export function hashPortalToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

export async function criarAcessoPortal(clienteId: number, baseUrl: string, validadeDias = 90) {
  const token = randomBytes(32).toString('hex');
  const expira_em = new Date(Date.now() + Math.min(365, Math.max(1, validadeDias)) * 86400000).toISOString();
  await getStore().insert(RESOURCES.portal_acessos, { cliente_id: clienteId, token_hash: hashPortalToken(token), expira_em, acessos: 0 });
  // normalizarOrigem: aceita base com ou sem esquema/barra final (e rejeita valor malformado).
  const base = normalizarOrigem(baseUrl);
  return { token, url: `${base}/portal/${token}`, expira_em };
}

async function clienteDoAtor(clienteId: number, actor: Parameters<typeof escopoDe>[0], escrita = false) {
  const clienteR = RESOURCES.clientes;
  const escopo = escopoDe(actor as never);
  const store = getStore();
  const cliente = await buscarRegistroDaEmpresa(
    (id) => store.get(clienteR, id),
    (where) => store.findOneWhere(clienteR, where),
    clienteR,
    clienteId,
    escopo
  );
  // O helper síncrono de carteira não autoriza clientes: a fonte de verdade é
  // o vínculo temporal representante_cliente, sempre dentro da empresa ativa.
  const clienteAutorizado = escrita
    ? await clienteNaCarteiraVigente(store, clienteId, escopo)
    : await clienteNaCarteira(store, clienteId, escopo);
  if (!clienteAutorizado) {
    throw new HttpError(404, 'Cliente não encontrado nesta empresa.');
  }
  // Escrita exige vínculo vigente; leitura também preserva o histórico da carteira.
  // Para gestão/consolidação, preserva-se a trava de escrita do escopo.
  if (escrita && (escopo.consolidado || idCarteiraDoEscopo(escopo) === null)) {
    assertRegistroDaEmpresaParaEscrita(clienteR, cliente, escopo);
  }
  return cliente;
}

async function acessosDoCliente(clienteId: number) {
  return getStore().list(RESOURCES.portal_acessos, {
    page: 1,
    pageSize: 100,
    sort: 'criado_em',
    dir: 'desc',
    filter: { cliente_id: clienteId },
  });
}

async function acessoDoCliente(clienteId: number, acessoId: number) {
  const acesso = await getStore().findOneWhere(RESOURCES.portal_acessos, { id: acessoId, cliente_id: clienteId });
  if (!acesso) throw new HttpError(404, 'Acesso não encontrado.');
  return acesso;
}

function empresaDoClientePortal(cliente: Row): number {
  const empresaId = Number(cliente.empresa_id);
  if (!Number.isSafeInteger(empresaId) || empresaId <= 0) {
    throw new HttpError(404, 'Cliente não encontrado.');
  }
  return empresaId;
}

async function autenticar(token: string): Promise<{ cliente: Row; acesso: Row | null }> {
  if (!/^[a-f0-9]{16,128}$/i.test(token)) throw new HttpError(404, 'Link inválido.');
  const s = getStore();
  const acesso = await s.findOneWhere(RESOURCES.portal_acessos, { token_hash: hashPortalToken(token) });
  if (acesso) {
    if (acesso.revogado_em || (acesso.expira_em && new Date(String(acesso.expira_em)).getTime() < Date.now())) throw new HttpError(410, 'Este acesso expirou ou foi revogado. Solicite um novo link.');
    const cliente = await s.get(RESOURCES.clientes, Number(acesso.cliente_id));
    if (!cliente || cliente.ativo === false) throw new HttpError(404, 'Cliente não encontrado.');
    await s.update(RESOURCES.portal_acessos, Number(acesso.id), { ultimo_acesso_em: new Date().toISOString(), acessos: Number(acesso.acessos || 0) + 1 });
    return { cliente, acesso };
  }
  throw new HttpError(404, 'Acesso não encontrado. Solicite um novo link seguro.');
}

const statusLabels: Record<string, string> = { cotacao: 'Aguardando sua decisão', aberta: 'Confirmado', pendente_aprovacao: 'Em aprovação', faturada: 'Enviado', entregue: 'Entregue', cancelada: 'Cancelado' };

export async function portalPedidos(req: Request, res: Response) {
  const { cliente, acesso } = await autenticar(String(req.params.token || ''));
  const empresaId = empresaDoClientePortal(cliente);
  const vendas = await getStore().list(RESOURCES.vendas, {
    page: 1,
    pageSize: 200,
    sort: 'data',
    dir: 'desc',
    filter: { cliente_id: Number(cliente.id), empresa_id: empresaId },
  });
  const pedidos = vendas.rows.map((v) => ({ id: Number(v.id), data: diaISO(v.data), status: String(v.status), status_label: statusLabels[String(v.status)] || v.status, total: Number(v.total || 0), previsao_entrega: v.previsao_entrega ? diaISO(v.previsao_entrega) : null, faturada_em: v.faturada_em || null, condicao_pagamento: v.condicao_pagamento || null }));
  res.json({ cliente: { id: Number(cliente.id), nome: cliente.nome, email: cliente.email || null }, acesso_seguro: !!acesso, total_pedidos: pedidos.length, pedidos });
}

export async function portalPedidoDetalhe(req: Request, res: Response) {
  const { cliente } = await autenticar(String(req.params.token || ''));
  const pedidoId = Number(req.params.id);
  if (!Number.isInteger(pedidoId) || pedidoId <= 0) throw new HttpError(400, 'ID inválido.');
  const s = getStore();
  const empresaId = empresaDoClientePortal(cliente);
  const venda = await s.findOneWhere(RESOURCES.vendas, {
    id: pedidoId,
    cliente_id: Number(cliente.id),
    empresa_id: empresaId,
  });
  if (!venda) throw new HttpError(404, 'Pedido não encontrado.');
  const [itens, tamanhos, decisoes] = await Promise.all([
    s.list(RESOURCES.itens_venda, { page: 1, pageSize: 500, filter: { venda_id: pedidoId, empresa_id: empresaId } }),
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 200 }),
    s.list(RESOURCES.cotacao_decisoes, { page: 1, pageSize: 100, filter: { venda_id: pedidoId }, sort: 'criado_em', dir: 'desc' }),
  ]);
  const produtoIds = [...new Set(itens.rows.map((item) => Number(item.produto_id)).filter((id) => Number.isSafeInteger(id) && id > 0))];
  const produtos = await s.findManyByIds(RESOURCES.produtos, produtoIds, empresaId);
  await attachImages(RESOURCES.produtos, produtos);
  const tam = new Map(tamanhos.rows.map((t) => [Number(t.id), String(t.codigo || '')]));
  const prod = new Map(produtos.map((p) => [Number(p.id), p]));
  const linhas = itens.rows.map((it) => { const p = prod.get(Number(it.produto_id)); return { produto_id: Number(it.produto_id), produto: p ? labelOf(RESOURCES.produtos, p) : `#${it.produto_id}`, sku: p?.sku || '', tamanho_id: Number(it.tamanho_id), tamanho: tam.get(Number(it.tamanho_id)) || '', quantidade: Number(it.quantidade || 0), preco_unitario: Number(it.preco_unitario || 0), desconto_pct: Number(it.desconto_pct || 0), subtotal: Number(it.subtotal || 0), foto: p?.foto_url || null }; });
  res.json({ id: pedidoId, data: diaISO(venda.data), status: String(venda.status), status_label: statusLabels[String(venda.status)] || venda.status, total: Number(venda.total || 0), frete: Number(venda.frete || 0), desconto: Number(venda.desconto || 0), previsao_entrega: venda.previsao_entrega || null, condicao_pagamento: venda.condicao_pagamento || null, observacoes: venda.observacoes || null, pode_decidir: venda.status === 'cotacao', itens: linhas, documentos: [
    venda.nfe_numero ? { tipo: 'NF-e', referencia: String(venda.nfe_numero) } : null,
    venda.fin_documento ? { tipo: 'Financeiro', referencia: String(venda.fin_documento) } : null,
  ].filter(Boolean), decisoes: decisoes.rows.map((d) => ({ decisao: d.decisao, responsavel: d.responsavel, mensagem: d.mensagem, criado_em: d.criado_em })) });
}

export async function decidirCotacao(req: Request, res: Response) {
  const { cliente } = await autenticar(String(req.params.token || ''));
  const id = Number(req.params.id); const decisao = String(req.body?.decisao || '');
  const responsavel = String(req.body?.responsavel || '').trim(); const mensagem = String(req.body?.mensagem || '').trim().slice(0, 2000);
  if (!['aceitar','recusar','alteracao'].includes(decisao)) throw new HttpError(400, 'Decisão inválida.');
  if (responsavel.length < 2) throw new HttpError(400, 'Informe o nome do responsável pelo aceite.');
  if (decisao !== 'aceitar' && !mensagem) throw new HttpError(400, 'Informe uma justificativa ou a alteração desejada.');
  const s = getStore();
  await s.transaction(async (tx) => {
    const empresaId = empresaDoClientePortal(cliente);
    const venda = await s.findOneWhere(RESOURCES.vendas, {
      id,
      cliente_id: Number(cliente.id),
      empresa_id: empresaId,
    }, tx);
    if (!venda) throw new HttpError(404, 'Cotação não encontrada.');
    if (venda.status !== 'cotacao') throw new HttpError(409, 'Esta cotação já foi respondida ou não está mais disponível.');
    const itens = await s.list(RESOURCES.itens_venda, {
      page: 1,
      pageSize: 500,
      filter: { venda_id: id, empresa_id: empresaId },
    }, tx);
    const produtoIds = [...new Set(itens.rows.map((item) => Number(item.produto_id)).filter((produtoId) => Number.isSafeInteger(produtoId) && produtoId > 0))];
    const produtos = await s.findManyByIds(RESOURCES.produtos, produtoIds, empresaId, tx);
    const produtosPermitidos = new Set(produtos.map((produto) => Number(produto.id)));
    if (itens.rows.some((item) => !produtosPermitidos.has(Number(item.produto_id)))) {
      throw new HttpError(409, 'Esta cotação contém produto fora da empresa vinculada ao seu acesso. Solicite a revisão do pedido.');
    }
    const proposta_hash = createHash('sha256').update(JSON.stringify({ venda: { id, total: venda.total, frete: venda.frete, desconto: venda.desconto }, itens: itens.rows.map((i) => ({ produto_id: i.produto_id, tamanho_id: i.tamanho_id, quantidade: i.quantidade, preco_unitario: i.preco_unitario, subtotal: i.subtotal })) })).digest('hex');
    await s.insert(RESOURCES.cotacao_decisoes, { venda_id: id, cliente_id: Number(cliente.id), decisao, responsavel, mensagem: mensagem || null, proposta_hash, ip: ipDoRequisitante(req), user_agent: String(req.headers['user-agent'] || '').slice(0, 500) }, tx);
    const status = decisao === 'aceitar' ? 'aberta' : decisao === 'recusar' ? 'cancelada' : 'cotacao';
    validarTransicao(String(venda.status), status);
    await s.update(RESOURCES.vendas, id, { status, observacoes: [venda.observacoes, `[Portal: ${responsavel} — ${decisao}${mensagem ? `: ${mensagem}` : ''}]`].filter(Boolean).join('\n') }, tx);
    await registrarTransicaoStatus(s, tx, {
      empresaId: Number(venda.empresa_id),
      vendaId: id,
      anterior: String(venda.status),
      novo: status,
      origem: 'portal',
      motivo: mensagem || `Cliente decidiu: ${decisao}`,
      usuarioNome: `Portal — ${responsavel}`,
      dados: { decisao, proposta_hash },
    });
    await s.audit({ usuario_id: null, usuario: `Portal — ${responsavel}`, acao: 'editar', recurso: 'vendas', registro_id: id, descricao: `Cotação #${id}: cliente decidiu ${decisao}`, dados: { decisao, proposta_hash }, empresa_id: empresaDoRegistroAudit(RESOURCES.clientes, cliente, null) }, tx);
  });
  res.json({ ok: true, mensagem: decisao === 'aceitar' ? 'Cotação aceita e pedido confirmado.' : decisao === 'recusar' ? 'Cotação recusada.' : 'Solicitação de alteração enviada.' });
}

/** Administração dos acessos: nunca devolve tokens antigos, apenas metadados. */
export async function administrarAcessosPortal(req: Request, res: Response) {
  const { currentUser } = await import('./auth');
  const { checkAccess } = await import('./services');
  const actor = currentUser(req); checkAccess(RESOURCES.clientes, actor, 'read');
  const clienteId = Number(req.params.id);
  const cliente = await clienteDoAtor(clienteId, actor);
  const lista = await acessosDoCliente(clienteId);
  const agora = Date.now();
  res.json({ cliente: cliente.nome, acessos: lista.rows.map((a) => ({ id: Number(a.id), criado_em: a.criado_em, expira_em: a.expira_em, ultimo_acesso_em: a.ultimo_acesso_em, acessos: Number(a.acessos || 0), status: a.revogado_em ? 'revogado' : a.expira_em && new Date(String(a.expira_em)).getTime() < agora ? 'expirado' : 'ativo' })) });
}

export async function gerarAcessoPortal(req: Request, res: Response) {
  const { currentUser } = await import('./auth'); const { checkAccess } = await import('./services');
  const actor = currentUser(req); checkAccess(RESOURCES.clientes, actor, 'update');
  const clienteId = Number(req.params.id); const s = getStore();
  const cliente = await clienteDoAtor(clienteId, actor, true);
  // Origem pública centralizada (APP_URL → cabeçalhos da requisição) — ver urlPublica.ts.
  const base = await urlBasePublicaAsync(req);
  const acesso = await criarAcessoPortal(clienteId, base, Number(req.body?.validade_dias) || 90);
  await s.audit({ usuario_id: actor.id, usuario: actor.name, acao: 'criar', recurso: 'clientes', registro_id: clienteId, descricao: `Novo acesso seguro ao portal gerado para ${cliente.nome}`, dados: { expira_em: acesso.expira_em }, empresa_id: empresaDoRegistroAudit(RESOURCES.clientes, cliente, actor) });
  res.status(201).json(acesso);
}

export async function revogarAcessoPortal(req: Request, res: Response) {
  const { currentUser } = await import('./auth'); const { checkAccess } = await import('./services');
  const actor = currentUser(req); checkAccess(RESOURCES.clientes, actor, 'update');
  const clienteId = Number(req.params.id), acessoId = Number(req.params.acessoId); const s = getStore();
  const cliente = await clienteDoAtor(clienteId, actor, true);
  const acesso = await acessoDoCliente(clienteId, acessoId);
  if (!acesso.revogado_em) await s.update(RESOURCES.portal_acessos, acessoId, { revogado_em: new Date().toISOString() });
  await s.audit({ usuario_id: actor.id, usuario: actor.name, acao: 'editar', recurso: 'clientes', registro_id: clienteId, descricao: `Acesso #${acessoId} ao portal revogado`, dados: { acesso_id: acessoId }, empresa_id: empresaDoRegistroAudit(RESOURCES.clientes, cliente, actor) });
  res.json({ ok: true });
}

export async function recomprarPedido(req: Request, res: Response) {
  const { cliente } = await autenticar(String(req.params.token || '')); const originalId = Number(req.params.id); const s = getStore();
  const empresaId = empresaDoClientePortal(cliente);
  const original = await s.findOneWhere(RESOURCES.vendas, {
    id: originalId,
    cliente_id: Number(cliente.id),
    empresa_id: empresaId,
  });
  if (!original) throw new HttpError(404, 'Pedido não encontrado.');
  if (original.status === 'cancelada') throw new HttpError(409, 'Pedido cancelado não pode ser usado para recompra.');
  const itens = await s.list(RESOURCES.itens_venda, {
    page: 1,
    pageSize: 500,
    filter: { venda_id: originalId, empresa_id: empresaId },
  });
  if (!itens.rows.length) throw new HttpError(409, 'O pedido não possui itens para recompra.');
  const produtoIds = [...new Set(itens.rows.map((item) => Number(item.produto_id)).filter((produtoId) => Number.isSafeInteger(produtoId) && produtoId > 0))];
  const produtos = await s.findManyByIds(RESOURCES.produtos, produtoIds, empresaId);
  const porId = new Map(produtos.map((p) => [Number(p.id), p]));
  const novo = await s.transaction(async (tx) => {
    const venda = await s.insert(RESOURCES.vendas, {
      empresa_id: empresaId,
      cliente_id: Number(cliente.id),
      data: new Date().toISOString().slice(0, 10),
      status: 'cotacao',
      canal_venda: original.canal_venda || 'site_varejo',
      condicao_pagamento: original.condicao_pagamento || 'Pendente',
      fin_status: 'a_receber',
      observacoes: `Recompra solicitada pelo portal a partir do pedido #${originalId}`,
    }, tx);
    for (const item of itens.rows) {
      const p = porId.get(Number(item.produto_id));
      if (!p) {
        throw new HttpError(409, `O produto #${Number(item.produto_id)} não pertence à empresa deste pedido ou não está disponível.`);
      }
      if (p.ativo === false || p.exibir_site === false) continue;
      const atacado = original.canal_venda === 'site_atacado';
      const quantidade = Number(item.quantidade || 0);
      const precoResolvido = await resolverPrecoComercial({
        produto: p,
        canal: atacado ? 'atacado' : 'varejo',
        condicao: atacado ? 'atacado_vista' : 'varejo_vista',
        escopo: escopoDeSistema(empresaId),
        clienteId: Number(cliente.id),
        tx,
        quantidade,
      });
      if (precoResolvido.preco_aplicado === null || precoResolvido.preco_aplicado <= 0) {
        throw new HttpError(409, `O SKU ${String(p.sku)} não possui preço válido para recompra no canal ${atacado ? 'atacado' : 'varejo'}.`);
      }
      if (atacado && Number(p.atacado_min_qtd ?? 0) > quantidade) {
        throw new HttpError(400, `O SKU ${String(p.sku)} exige mínimo de ${Number(p.atacado_min_qtd)} peças no atacado.`);
      }
      const preco = precoResolvido.preco_aplicado;
      await s.insert(RESOURCES.itens_venda, {
        empresa_id: empresaId,
        venda_id: Number(venda.id),
        produto_id: Number(item.produto_id),
        tamanho_id: Number(item.tamanho_id),
        quantidade,
        preco_unitario: preco,
        desconto_pct: 0,
        subtotal: Math.round(preco * quantidade * 100) / 100,
      }, tx);
    }
    const { recalcularTotal } = await import('./itens'); const total = await recalcularTotal('venda', Number(venda.id), tx);
    await s.audit({ usuario_id: null, usuario: `Portal — ${cliente.nome}`, acao: 'criar', recurso: 'vendas', registro_id: Number(venda.id), descricao: `Recompra do pedido #${originalId} solicitada pelo portal`, dados: { pedido_origem: originalId, total }, empresa_id: empresaDoRegistroAudit(RESOURCES.clientes, cliente, null) }, tx);
    return { id: Number(venda.id), total };
  });
  res.status(201).json({ ok: true, pedido_id: novo.id, total: novo.total, mensagem: 'Recompra criada como nova cotação para conferência.' });
}
