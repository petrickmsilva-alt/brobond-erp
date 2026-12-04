// ============================================================
// Previsão de Demanda — sugere quanto produzir baseado no histórico.
//
// Usa média móvel ponderada (mais peso para meses recentes) + sazonalidade
// básica (meses do ano) para prever demanda dos próximos 30/60/90 dias.
//
// GET /api/predicao/demanda    — previsão por produto (com sugestão de OP)
// GET /api/predicao/insumos    — insumos necessários para a produção prevista
// ============================================================
import type { Request, Response } from 'express';
import { getStore } from './services';
import { getResource } from './resources';
import { checkAccess, getRecord } from './services';
import { currentUser } from './auth';
import type { AuthUser } from './auth';
import { escopoDoAtor } from './empresa';
import { labelOf } from './store';
import type { Row } from './store';
import { diaISO, round2 } from './utils';


/**
 * Calcula previsão de demanda para um produto.
 * Método: média móvel ponderada dos últimos 6 meses de vendas faturadas.
 * Peso: mês mais recente = 6, anterior = 5, ... até 1. Total = 21.
 */
function preverDemandaMensal(vendasPorMes: number[]): number {
  if (!vendasPorMes.length) return 0;
  const pesos = [6, 5, 4, 3, 2, 1]; // mais recente → mais peso
  let somaPonderada = 0;
  let somaPesos = 0;
  for (let i = 0; i < Math.min(vendasPorMes.length, 6); i++) {
    somaPonderada += vendasPorMes[i] * pesos[i];
    somaPesos += pesos[i];
  }
  return somaPesos > 0 ? round2(somaPonderada / somaPesos) : 0;
}

/** GET /api/predicao/demanda — previsão por produto. */
export async function predicaoDemanda(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('produtos')!, actor, 'read');

  const s = getStore();
  // MULTIEMPRESA: a previsão é da empresa ativa. Sem o recorte, o histórico de
  // vendas, o estoque e as OPs das OUTRAS empresas entravam no cálculo — e a
  // previsão de A saía contaminada pelos números de B.
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const empresaId = escopo.empresaId;
  const dias = Math.min(180, Math.max(7, Number(req.query.dias) || 30));
  const categoriaId = req.query.categoria_id ? Number(req.query.categoria_id) : undefined;
  const colecaoId = req.query.colecao_id ? Number(req.query.colecao_id) : undefined;

  // Busca todos os produtos ativos
  const filter: Record<string, unknown> = { ativo: true, empresa_id: empresaId };
  if (categoriaId) filter.categoria_id = categoriaId;
  if (colecaoId) filter.colecao_id = colecaoId;
  const produtos = await s.list(getResource('produtos')!, { page: 1, pageSize: 2000, filter });

  // Busca vendas faturadas dos últimos 6 meses
  const seisMesesAtras = new Date();
  // `setMonth(getMonth() - 6)` "transborda" em dias no fim do mês (ex.: 31/03
  // vira 01/04 ao voltar para fevereiro), encurtando a janela. Fixar o dia em 1
  // mantém a janela exata de 6 meses.
  seisMesesAtras.setDate(1);
  seisMesesAtras.setMonth(seisMesesAtras.getMonth() - 6);
  const seisMesesStr = seisMesesAtras.toISOString().slice(0, 10);

  const vendas = await s.list(getResource('vendas')!, { page: 1, pageSize: 5000, sort: 'faturada_em', dir: 'asc', filter: { empresa_id: empresaId } });
  const vendasFaturadas = vendas.rows.filter(
    (v) => ['faturada', 'entregue'].includes(String(v.status)) && diaISO(v.faturada_em || v.data) >= seisMesesStr
  );

  // Agrega uma única vez por produto/mês. O algoritmo anterior percorria
  // vendas × itens para cada produto e mês (O(P×6×V×I)).
  const itensVenda = await s.list(getResource('itens_venda')!, { page: 1, pageSize: 20000, filter: { empresa_id: empresaId } });
  const mesPorVenda = new Map(vendasFaturadas.map((v) => [Number(v.id), diaISO(v.faturada_em || v.data).slice(0, 7)]));
  const vendasPorProdutoMes = new Map<number, Map<string, number>>();
  for (const item of itensVenda.rows) {
    const mes = mesPorVenda.get(Number(item.venda_id));
    const produtoId = Number(item.produto_id);
    if (!mes || !Number.isSafeInteger(produtoId) || produtoId <= 0) continue;
    let porMes = vendasPorProdutoMes.get(produtoId);
    if (!porMes) {
      porMes = new Map<string, number>();
      vendasPorProdutoMes.set(produtoId, porMes);
    }
    porMes.set(mes, (porMes.get(mes) ?? 0) + Number(item.quantidade || 0));
  }

  // Busca estoque atual
  const estoques = await s.list(getResource('estoques')!, { page: 1, pageSize: 10000, filter: { empresa_id: empresaId } });
  const saldoPorProduto = new Map<number, number>();
  for (const e of estoques.rows) {
    const pid = Number(e.produto_id);
    saldoPorProduto.set(pid, (saldoPorProduto.get(pid) || 0) + Number(e.quantidade || 0));
  }

  // Busca OPs em andamento
  const ordens = await s.list(getResource('ordens')!, { page: 1, pageSize: 2000, filter: { status: 'em_producao', empresa_id: empresaId } });
  const producaoPorProduto = new Map<number, number>();
  for (const o of ordens.rows) {
    const pid = Number(o.produto_id);
    producaoPorProduto.set(pid, (producaoPorProduto.get(pid) || 0) + Number(o.quantidade || 0));
  }

  // Calcula previsão para cada produto
  const previsoes: Row[] = [];
  for (const p of produtos.rows) {
    const pid = Number(p.id);

    // Histórico de vendas por mês (últimos 6 meses, mês mais recente primeiro).
    const vendasPorMes: number[] = [];
    const porMes = vendasPorProdutoMes.get(pid);
    for (let m = 0; m < 6; m++) {
      const mesRef = new Date();
      // Fixar o dia em 1 antes de recuar evita transbordo em dias 29–31.
      mesRef.setDate(1);
      mesRef.setMonth(mesRef.getMonth() - m);
      const mesStr = mesRef.toISOString().slice(0, 7); // YYYY-MM
      vendasPorMes.push(porMes?.get(mesStr) ?? 0);
    }

    const demandaMensal = preverDemandaMensal(vendasPorMes);
    const demandaPeriodo = round2(demandaMensal * (dias / 30));
    const saldoAtual = saldoPorProduto.get(pid) || 0;
    const emProducao = producaoPorProduto.get(pid) || 0;
    const necessidade = Math.max(0, round2(demandaPeriodo - saldoAtual - emProducao));

    const totalVendido6m = vendasPorMes.reduce((s, v) => s + v, 0);

    previsoes.push({
      id: pid,
      sku: p.sku,
      nome: p.nome,
      categoria: p.categoria_id__label || null,
      // Vendas históricas
      vendas_6m: totalVendido6m,
      vendas_por_mes: vendasPorMes.reverse(), // mês mais antigo primeiro
      // Previsão
      demanda_mensal: demandaMensal,
      demanda_periodo: demandaPeriodo,
      dias: dias,
      // Situação atual
      saldo_estoque: saldoAtual,
      em_producao: emProducao,
      // Sugestão
      necessidade_producao: necessidade,
      sugestao_op: necessidade > 0 ? Math.ceil(necessidade) : 0,
      // Status
      status: necessidade <= 0 ? 'ok' : saldoAtual <= 0 ? 'critico' : 'alerta',
    });
  }

  // Ordena: críticos primeiro, depois por necessidade decrescente
  previsoes.sort((a, b) => {
    if (a.status === 'critico' && b.status !== 'critico') return -1;
    if (b.status === 'critico' && a.status !== 'critico') return 1;
    return b.necessidade_producao - a.necessidade_producao;
  });

  res.json({
    dias,
    total_produtos: previsoes.length,
    produtos_ok: previsoes.filter((p) => p.status === 'ok').length,
    produtos_alerta: previsoes.filter((p) => p.status === 'alerta').length,
    produtos_critico: previsoes.filter((p) => p.status === 'critico').length,
    total_sugerido: round2(previsoes.reduce((s, p) => s + p.necessidade_producao, 0)),
    previsoes,
  });
}

/** GET /api/predicao/insumos — insumos necessários para a produção prevista. */
export async function predicaoInsumos(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(getResource('produtos')!, actor, 'read');

  const s = getStore();
  // MULTIEMPRESA: idem predicaoDemanda — cada empresa prevê com os seus números.
  const escopo = escopoDoAtor(actor as unknown as AuthUser);
  const empresaId = escopo.empresaId;
  // Primeiro, pega a previsão de demanda
  const dias = Math.min(180, Math.max(7, Number(req.query.dias) || 30));

  // Carrega os conjuntos uma vez e agrega somente vendas faturadas/entregues
  // dentro da janela de seis meses, evitando contar cancelamentos e itens órfãos.
  const produtos = await s.list(getResource('produtos')!, { page: 1, pageSize: 2000, filter: { ativo: true, empresa_id: empresaId } });
  const vendas = await s.list(getResource('vendas')!, { page: 1, pageSize: 5000, filter: { empresa_id: empresaId } });
  const itensVenda = await s.list(getResource('itens_venda')!, { page: 1, pageSize: 20000, filter: { empresa_id: empresaId } });
  const estoques = await s.list(getResource('estoques')!, { page: 1, pageSize: 10000, filter: { empresa_id: empresaId } });
  const seisMesesAtras = new Date();
  seisMesesAtras.setDate(1);
  seisMesesAtras.setMonth(seisMesesAtras.getMonth() - 6);
  const seisMesesStr = seisMesesAtras.toISOString().slice(0, 10);
  const idsVendasFaturadas = new Set(
    vendas.rows
      .filter((v) => ['faturada', 'entregue'].includes(String(v.status)) && diaISO(v.faturada_em || v.data) >= seisMesesStr)
      .map((v) => Number(v.id))
  );
  const vendidoPorProduto = new Map<number, number>();
  for (const item of itensVenda.rows) {
    const produtoId = Number(item.produto_id);
    if (!idsVendasFaturadas.has(Number(item.venda_id)) || !Number.isSafeInteger(produtoId) || produtoId <= 0) continue;
    vendidoPorProduto.set(produtoId, (vendidoPorProduto.get(produtoId) ?? 0) + Number(item.quantidade || 0));
  }

  // Calcula necessidade de produção por produto (simplificado)
  const saldoPorProduto = new Map<number, number>();
  for (const e of estoques.rows) {
    const pid = Number(e.produto_id);
    saldoPorProduto.set(pid, (saldoPorProduto.get(pid) || 0) + Number(e.quantidade || 0));
  }

  // Para cada produto, calcula demanda e necessidade
  const necessidadePorProduto = new Map<number, number>();
  for (const p of produtos.rows) {
    const pid = Number(p.id);
    const totalVendido = vendidoPorProduto.get(pid) ?? 0;
    const mediaMensal = totalVendido / 6; // média dos últimos seis meses faturados
    const demanda = round2(mediaMensal * (dias / 30));
    const saldo = saldoPorProduto.get(pid) || 0;
    const necessidade = Math.max(0, demanda - saldo);
    if (necessidade > 0) necessidadePorProduto.set(pid, Math.ceil(necessidade));
  }

  // Busca fichas e itens em lotes, não uma consulta por produto/ficha.
  // Antes, cada produto com necessidade disparava 2 round-trips sequenciais.
  const fichasRows: Row[] = [];
  for (let page = 1; ; page++) {
    const pagina = await s.list(getResource('fichas')!, {
      page, pageSize: 1_000, sort: 'id', dir: 'asc', filter: { empresa_id: empresaId },
    });
    fichasRows.push(...pagina.rows);
    if (fichasRows.length >= pagina.total || pagina.rows.length === 0) break;
  }
  const fichaPorProduto = new Map<number, Row>();
  for (const ficha of fichasRows) {
    const produtoId = Number(ficha.produto_id);
    if (Number.isSafeInteger(produtoId) && produtoId > 0 && !fichaPorProduto.has(produtoId)) {
      fichaPorProduto.set(produtoId, ficha);
    }
  }

  const itensFichaRows: Row[] = [];
  for (let page = 1; ; page++) {
    const pagina = await s.list(getResource('itens_ficha_tecnica')!, {
      page, pageSize: 1_000, sort: 'id', dir: 'asc', filter: { empresa_id: empresaId },
    });
    itensFichaRows.push(...pagina.rows);
    if (itensFichaRows.length >= pagina.total || pagina.rows.length === 0) break;
  }
  const itensPorFicha = new Map<number, Row[]>();
  for (const item of itensFichaRows) {
    const fichaId = Number(item.ficha_id);
    const grupo = itensPorFicha.get(fichaId) ?? [];
    grupo.push(item);
    itensPorFicha.set(fichaId, grupo);
  }

  // Calcula consumo de insumos a partir dos índices em memória.
  const insumoNecessario = new Map<number, { insumo_id: number; nome: string; unidade: string; quantidade: number; saldo: number; faltante: number }>();
  for (const [pid, qtdProd] of necessidadePorProduto) {
    const ficha = fichaPorProduto.get(pid);
    if (!ficha) continue;
    const itensFicha = itensPorFicha.get(Number(ficha.id)) ?? [];
    for (const item of itensFicha) {
      const insId = Number(item.insumo_id);
      const consumo = Number(item.consumo || 0);
      const perda = Number(item.perda_pct || 0);
      if (!insId || consumo <= 0) continue;

      const totalInsumo = round2(qtdProd * consumo * (1 + perda / 100));
      const atual = insumoNecessario.get(insId) || { insumo_id: insId, nome: '', unidade: '', quantidade: 0, saldo: 0, faltante: 0 };
      atual.quantidade += totalInsumo;
      insumoNecessario.set(insId, atual);
    }
  }

  // Busca dados dos insumos e saldo
  const insumos = await s.list(getResource('insumos')!, { page: 1, pageSize: 2000, filter: { empresa_id: empresaId } });
  const estoqueIns = await s.list(getResource('estoque_insumos')!, { page: 1, pageSize: 2000, filter: { empresa_id: empresaId } });
  const saldoInsMap = new Map(estoqueIns.rows.map((e) => [Number(e.insumo_id), Number(e.quantidade || 0)]));
  const insumosPorId = new Map(insumos.rows.map((insumo) => [Number(insumo.id), insumo]));

  const resultado = [...insumoNecessario.values()].map((item) => {
    const ins = insumosPorId.get(item.insumo_id);
    item.nome = ins ? labelOf(getResource('insumos')!, ins) : `#${item.insumo_id}`;
    item.unidade = ins?.unidade || 'un';
    item.saldo = saldoInsMap.get(item.insumo_id) || 0;
    item.faltante = Math.max(0, round2(item.quantidade - item.saldo));
    return item;
  });

  resultado.sort((a, b) => b.faltante - a.faltante);

  res.json({
    dias,
    total_insumos: resultado.length,
    insumos_com_falta: resultado.filter((i) => i.faltante > 0).length,
    insumos: resultado,
  });
}
