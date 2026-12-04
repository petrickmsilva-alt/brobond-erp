// Página de detalhe do produto: consolida fotos, grade de estoque
// (tamanhos × locais), últimas movimentações, OPs abertas e ficha técnica.
// Usa apenas o contrato genérico do Store, então funciona no Postgres e no
// modo demonstração.
import type { Request, Response } from 'express';
import { currentUser } from './auth';
import { HttpError } from './errors';
import { RESOURCES } from './resources';
import { checkAccess, escopoDe, getRecord, getStore, gradeDoProduto, validarReferenciasDeSaida } from './services';
import { medidasDaGrade } from './medidas';
import { parseId } from './validate';

/**
 * GET /api/produtos/:id/tamanhos — apenas os tamanhos da grade efetiva do
 * produto (grade do produto, senão da categoria). Serve para os seletores de
 * tamanho (Movimentações, contagem de Inventário) não misturarem PP–GG com
 * 36–48. Sem grade definida, devolve a lista completa para não travar o uso.
 */
export async function produtoTamanhos(req: Request, res: Response) {
  const actor = currentUser(req);
  checkAccess(RESOURCES.produtos, actor, 'read');
  const escopo = escopoDe(actor);
  const id = parseId(req.params.id);
  const s = getStore();
  const produto = await s.findOneWhere(RESOURCES.produtos, { id, empresa_id: escopo.empresaId });
  if (!produto) throw new HttpError(404, 'Produto não encontrado.');
  const grade = await gradeDoProduto(produto);
  if (grade) {
    res.json({ grade: { id: grade.gradeId, nome: grade.gradeNome }, tamanhos: grade.tamanhos });
    return;
  }
  const todos = await s.list(RESOURCES.tamanhos, { page: 1, pageSize: 500, sort: 'ordem', dir: 'asc' });
  res.json({
    grade: null,
    tamanhos: todos.rows.map((t) => ({ id: Number(t.id), codigo: String(t.codigo || '') })),
  });
}

export async function productDetail(req: Request, res: Response) {
  const r = RESOURCES.produtos;
  const actor = currentUser(req);
  checkAccess(r, actor, 'read');
  const escopo = escopoDe(actor);
  const id = parseId(req.params.id);
  const s = getStore();

  const produto = await getRecord(r, id, escopo);

  const [tamanhos, estoques, movimentacoes, ordens, fichas, gradeInfo] = await Promise.all([
    s.list(RESOURCES.tamanhos, { page: 1, pageSize: 200 }),
    s.list(RESOURCES.estoques, { page: 1, pageSize: 1000, filter: { empresa_id: escopo.empresaId, produto_id: id } }),
    s.list(RESOURCES.movimentacoes, { page: 1, pageSize: 15, filter: { empresa_id: escopo.empresaId, produto_id: id }, sort: 'data', dir: 'desc' }),
    s.list(RESOURCES.ordens, { page: 1, pageSize: 50, filter: { empresa_id: escopo.empresaId, produto_id: id }, sort: 'id', dir: 'desc' }),
    s.list(RESOURCES.fichas, { page: 1, pageSize: 1, filter: { empresa_id: escopo.empresaId, produto_id: id } }),
    gradeDoProduto(produto),
  ]);
  await Promise.all([
    validarReferenciasDeSaida(RESOURCES.estoques, estoques.rows, escopo),
    validarReferenciasDeSaida(RESOURCES.movimentacoes, movimentacoes.rows, escopo),
    validarReferenciasDeSaida(RESOURCES.ordens, ordens.rows, escopo),
    validarReferenciasDeSaida(RESOURCES.fichas, fichas.rows, escopo),
  ]);

  // Grade: locais × tamanhos. Com grade definida (produto ou categoria),
  // mostra somente os tamanhos daquela grade — sem misturar com outras.
  const locais = Array.from(new Set(estoques.rows.map((e) => String(e.local || 'loja')))).sort();
  const sizesUsed = new Set(estoques.rows.map((e) => Number(e.tamanho_id)));
  const colunas = gradeInfo
    ? gradeInfo.tamanhos.map((t) => ({ id: t.id, codigo: t.codigo }))
    : tamanhos.rows
        .filter((t) => sizesUsed.has(Number(t.id)) || estoques.rows.length === 0)
        .map((t) => ({ id: Number(t.id), codigo: String(t.codigo) }));
  // Indexa as células uma vez. A busca find() dentro de locais × tamanhos
  // varria todo o estoque para cada célula (O(L×T×E)).
  const estoquePorCelula = new Map<string, (typeof estoques.rows)[number]>();
  for (const item of estoques.rows) {
    const chave = `${String(item.local || 'loja')}\u0000${Number(item.tamanho_id)}`;
    // Preserva o comportamento anterior de find(): primeira linha vence.
    if (!estoquePorCelula.has(chave)) estoquePorCelula.set(chave, item);
  }
  const grade = locais.map((local) => {
    const celulas = colunas.map((c) => {
      const e = estoquePorCelula.get(`${local}\u0000${c.id}`);
      return { tamanho_id: c.id, quantidade: e ? Number(e.quantidade) : 0, estoque_min: e ? Number(e.estoque_min || 0) : 0, estoque_id: e ? Number(e.id) : null };
    });
    return { local, celulas, total: celulas.reduce((a, c) => a + c.quantidade, 0) };
  });
  const totalPecas = estoques.rows.reduce((a, e) => a + Number(e.quantidade || 0), 0);
  const abaixoMinimo = estoques.rows.filter((e) => Number(e.estoque_min) > 0 && Number(e.quantidade) <= Number(e.estoque_min)).length;

  const ficha = fichas.rows[0] || null;
  const medidas = gradeInfo ? await medidasDaGrade(gradeInfo.gradeId) : null;
  const custoBase = Number(produto.custo || 0);
  const custoFicha = ficha ? Number(ficha.mao_obra || 0) + Number(ficha.custos_indiretos || 0) : 0;
  const margem = ficha ? Number(ficha.margem_pct || 0) : 0;
  const custoTotal = custoBase + custoFicha;
  const precoSugerido = custoTotal > 0 ? Math.round(custoTotal * (1 + margem / 100) * 100) / 100 : null;
  const precoVenda = Number(produto.preco_venda || 0);
  const margemReal = precoVenda > 0 && custoTotal > 0 ? Math.round(((precoVenda - custoTotal) / precoVenda) * 10000) / 100 : null;

  res.json({
    produto,
    estoque: { totalPecas, abaixoMinimo, valor: totalPecas * custoBase, colunas, grade },
    grade: gradeInfo ? { id: gradeInfo.gradeId, nome: gradeInfo.gradeNome } : null,
    medidas,
    movimentacoes: movimentacoes.rows,
    ordens: { abertas: ordens.rows.filter((o) => ['planejada', 'em_producao'].includes(String(o.status))), recentes: ordens.rows.slice(0, 8) },
    custo: { ficha, custoBase, custoFicha, custoTotal, margem, precoSugerido, precoVenda, margemReal },
  });
}
