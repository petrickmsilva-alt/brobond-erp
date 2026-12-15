import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const skip = process.env.DATABASE_URL ? false : 'requer DATABASE_URL (gate PostgreSQL real)';

test('relações sem empresa_id própria recusam vínculos cross-tenant/cross-parent', { skip }, async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const sufixo = randomUUID().replace(/-/g, '').slice(0, 12);
  let empresaA: number | null = null;
  let empresaB: number | null = null;
  let clienteA: number | null = null;
  let clienteB: number | null = null;
  let produtoA: number | null = null;
  let produtoB: number | null = null;
  let catalogoA: number | null = null;
  let catalogoB: number | null = null;
  let vendaA: number | null = null;
  let vendaB: number | null = null;
  try {
    const a = await query('INSERT INTO empresas (nome, ativo) VALUES ($1, true) RETURNING id', [`Tenant A ${sufixo}`]);
    empresaA = Number(a.rows[0].id);
    const b = await query('INSERT INTO empresas (nome, ativo) VALUES ($1, true) RETURNING id', [`Tenant B ${sufixo}`]);
    empresaB = Number(b.rows[0].id);
    const ca = await query('INSERT INTO clientes (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Cliente A ${sufixo}`, empresaA]);
    clienteA = Number(ca.rows[0].id);
    const cb = await query('INSERT INTO clientes (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Cliente B ${sufixo}`, empresaB]);
    clienteB = Number(cb.rows[0].id);
    const pa = await query('INSERT INTO produtos (sku, nome, empresa_id) VALUES ($1, $2, $3) RETURNING id', [`SKU-A-${sufixo}`, `Produto A ${sufixo}`, empresaA]);
    produtoA = Number(pa.rows[0].id);
    const pb = await query('INSERT INTO produtos (sku, nome, empresa_id) VALUES ($1, $2, $3) RETURNING id', [`SKU-B-${sufixo}`, `Produto B ${sufixo}`, empresaB]);
    produtoB = Number(pb.rows[0].id);
    const ga = await query('INSERT INTO catalogos (nome, token, empresa_id) VALUES ($1, $2, $3) RETURNING id', [`Catálogo A ${sufixo}`, `catalogo-a-${sufixo}`, empresaA]);
    catalogoA = Number(ga.rows[0].id);
    const gb = await query('INSERT INTO catalogos (nome, token, empresa_id) VALUES ($1, $2, $3) RETURNING id', [`Catálogo B ${sufixo}`, `catalogo-b-${sufixo}`, empresaB]);
    catalogoB = Number(gb.rows[0].id);
    await assert.rejects(
      () => query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2)', [empresaA, clienteB]),
      (error: any) => error?.code === '23503' && error?.constraint === 'fk_vendas_empresa_cliente'
    );
    const va = await query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2) RETURNING id', [empresaA, clienteA]);
    vendaA = Number(va.rows[0].id);
    const vb = await query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2) RETURNING id', [empresaB, clienteB]);
    vendaB = Number(vb.rows[0].id);

    await assert.rejects(
      () => query('INSERT INTO catalogo_compartilhamentos (catalogo_id, cliente_id, token_hash) VALUES ($1, $2, $3)', [catalogoA, clienteB, `share-cross-${sufixo}`]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_compartilhamentos_cliente_tenant_check'
    );
    const shareA = await query(
      'INSERT INTO catalogo_compartilhamentos (catalogo_id, cliente_id, token_hash) VALUES ($1, $2, $3) RETURNING id',
      [catalogoA, clienteA, `share-ok-${sufixo}`]
    );
    const shareB = await query(
      'INSERT INTO catalogo_compartilhamentos (catalogo_id, cliente_id, token_hash) VALUES ($1, $2, $3) RETURNING id',
      [catalogoB, clienteB, `share-b-${sufixo}`]
    );

    await assert.rejects(
      () => query("INSERT INTO catalogo_eventos (catalogo_id, produto_id, tipo) VALUES ($1, $2, 'produto_visualizado')", [catalogoA, produtoB]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_produto_tenant_check'
    );
    await assert.rejects(
      () => query("INSERT INTO catalogo_eventos (catalogo_id, pedido_id, tipo) VALUES ($1, $2, 'pedido_enviado')", [catalogoA, vendaB]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_pedido_tenant_check'
    );
    await assert.rejects(
      () => query("INSERT INTO catalogo_eventos (catalogo_id, compartilhamento_id, tipo) VALUES ($1, $2, 'abertura')", [catalogoA, shareB.rows[0].id]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_compartilhamento_parent_check'
    );
    const eventoValido = await query(
      "INSERT INTO catalogo_eventos (catalogo_id, compartilhamento_id, produto_id, pedido_id, tipo) VALUES ($1, $2, $3, $4, 'produto_visualizado') RETURNING id",
      [catalogoA, shareA.rows[0].id, produtoA, vendaA]
    );
    assert.equal(eventoValido.rows.length, 1);

    await assert.rejects(
      () => query(
        "INSERT INTO cotacao_decisoes (venda_id, cliente_id, decisao, responsavel, proposta_hash) VALUES ($1, $2, 'aceitar', 'Teste', $3)",
        [vendaA, clienteB, `hash-cross-${sufixo}`]
      ),
      (error: any) => error?.code === '23514' && error?.constraint === 'cotacao_decisoes_cliente_venda_tenant_check'
    );
    const decisaoValida = await query(
      "INSERT INTO cotacao_decisoes (venda_id, cliente_id, decisao, responsavel, proposta_hash) VALUES ($1, $2, 'aceitar', 'Teste', $3) RETURNING id",
      [vendaA, clienteA, `hash-ok-${sufixo}`]
    );
    assert.equal(decisaoValida.rows.length, 1);

    await assert.rejects(
      () => query('UPDATE clientes SET empresa_id = $1 WHERE id = $2', [empresaB, clienteA]),
      (error: any) => error?.code === '23514' && error?.constraint === 'clientes_tenant_references_update_check'
    );
    await assert.rejects(
      () => query('UPDATE produtos SET empresa_id = $1 WHERE id = $2', [empresaB, produtoA]),
      (error: any) => error?.code === '23514' && error?.constraint === 'produtos_catalogo_tenant_update_check'
    );
    await assert.rejects(
      () => query('UPDATE catalogos SET empresa_id = $1 WHERE id = $2', [empresaB, catalogoA]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogos_tenant_references_update_check'
    );
    await assert.rejects(
      () => query('UPDATE vendas SET empresa_id = $1 WHERE id = $2', [empresaB, vendaA]),
      (error: any) => error?.code === '23514' && error?.constraint === 'vendas_tenant_references_update_check'
    );
    await assert.rejects(
      () => query('UPDATE catalogo_compartilhamentos SET catalogo_id = $1 WHERE id = $2', [catalogoB, shareA.rows[0].id]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_compartilhamentos_eventos_parent_update_check'
    );
  } finally {
    if (catalogoA !== null || catalogoB !== null) {
      await query('DELETE FROM catalogo_eventos WHERE catalogo_id = ANY($1::int[])', [[catalogoA, catalogoB].filter((v): v is number => v !== null)]).catch(() => undefined);
      await query('DELETE FROM catalogo_compartilhamentos WHERE catalogo_id = ANY($1::int[])', [[catalogoA, catalogoB].filter((v): v is number => v !== null)]).catch(() => undefined);
    }
    if (vendaA !== null || vendaB !== null) await query('DELETE FROM cotacao_decisoes WHERE venda_id = ANY($1::int[])', [[vendaA, vendaB].filter((v): v is number => v !== null)]).catch(() => undefined);
    if (vendaA !== null || vendaB !== null) await query('DELETE FROM vendas WHERE id = ANY($1::int[])', [[vendaA, vendaB].filter((v): v is number => v !== null)]).catch(() => undefined);
    if (catalogoA !== null || catalogoB !== null) await query('DELETE FROM catalogos WHERE id = ANY($1::int[])', [[catalogoA, catalogoB].filter((v): v is number => v !== null)]).catch(() => undefined);
    if (produtoA !== null || produtoB !== null) await query('DELETE FROM produtos WHERE id = ANY($1::int[])', [[produtoA, produtoB].filter((v): v is number => v !== null)]).catch(() => undefined);
    if (clienteA !== null || clienteB !== null) await query('DELETE FROM clientes WHERE id = ANY($1::int[])', [[clienteA, clienteB].filter((v): v is number => v !== null)]).catch(() => undefined);
    if (empresaA !== null) await query('DELETE FROM empresas WHERE id = $1', [empresaA]).catch(() => undefined);
    if (empresaB !== null) await query('DELETE FROM empresas WHERE id = $1', [empresaB]).catch(() => undefined);
  }
});


test('compras, devoluções, expedição, documentos fiscais e cobranças bloqueiam referências cross-tenant', { skip }, async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();
  const sufixo = randomUUID().replace(/-/g, '').slice(0, 12);
  const empresas: number[] = [];
  const ids: Record<string, number> = {};
  try {
    for (const nome of ['A', 'B']) {
      const r = await query('INSERT INTO empresas (nome, ativo) VALUES ($1, true) RETURNING id', [`Tenant ${nome} ${sufixo}`]);
      empresas.push(Number(r.rows[0].id));
    }
    const [empresaA, empresaB] = empresas;
    const fornecedorA = await query('INSERT INTO fornecedores (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Fornecedor A ${sufixo}`, empresaA]);
    const fornecedorB = await query('INSERT INTO fornecedores (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Fornecedor B ${sufixo}`, empresaB]);
    const contaA = await query('INSERT INTO contas_financeiras (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Conta A ${sufixo}`, empresaA]);
    const contaB = await query('INSERT INTO contas_financeiras (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Conta B ${sufixo}`, empresaB]);
    const clienteA = await query('INSERT INTO clientes (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Cliente A ${sufixo}`, empresaA]);
    const clienteB = await query('INSERT INTO clientes (nome, empresa_id) VALUES ($1, $2) RETURNING id', [`Cliente B ${sufixo}`, empresaB]);
    const vendaA = await query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2) RETURNING id', [empresaA, clienteA.rows[0].id]);
    const vendaB = await query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2) RETURNING id', [empresaB, clienteB.rows[0].id]);
    const vendaB2 = await query('INSERT INTO vendas (empresa_id, cliente_id) VALUES ($1, $2) RETURNING id', [empresaB, clienteB.rows[0].id]);
    const compraA = await query('INSERT INTO compras (empresa_id, fornecedor_id, fin_conta_id) VALUES ($1, $2, $3) RETURNING id', [empresaA, fornecedorA.rows[0].id, contaA.rows[0].id]);
    const documentoA = await query('INSERT INTO documentos_fiscais (empresa_id, venda_id) VALUES ($1, $2) RETURNING id', [empresaA, vendaA.rows[0].id]);
    const documentoB = await query('INSERT INTO documentos_fiscais (empresa_id, venda_id) VALUES ($1, $2) RETURNING id', [empresaB, vendaB.rows[0].id]);
    const lancamentoB = await query('INSERT INTO lancamentos_financeiros (empresa_id, descricao, valor) VALUES ($1, $2, $3) RETURNING id', [empresaB, `Lançamento B ${sufixo}`, 10]);
    ids.compraA = Number(compraA.rows[0].id);
    ids.documentoA = Number(documentoA.rows[0].id);
    ids.documentoB = Number(documentoB.rows[0].id);
    ids.vendaA = Number(vendaA.rows[0].id);
    ids.vendaB = Number(vendaB.rows[0].id);
    ids.vendaB2 = Number(vendaB2.rows[0].id);

    await assert.rejects(() => query('INSERT INTO compras (empresa_id, fornecedor_id) VALUES ($1, $2)', [empresaA, fornecedorB.rows[0].id]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_compras_empresa_fornecedor');
    await assert.rejects(() => query('INSERT INTO compras (empresa_id, fin_conta_id) VALUES ($1, $2)', [empresaA, contaB.rows[0].id]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_compras_empresa_conta');
    await assert.rejects(() => query('INSERT INTO envios (empresa_id, venda_id) VALUES ($1, $2)', [empresaA, vendaB.rows[0].id]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_envios_empresa_venda');
    await assert.rejects(() => query('INSERT INTO documentos_fiscais (empresa_id, venda_id) VALUES ($1, $2)', [empresaA, vendaB2.rows[0].id]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_documentos_fiscais_empresa_venda');
    await assert.rejects(() => query('INSERT INTO devolucoes (empresa_id, venda_id, cliente_id, motivo) VALUES ($1, $2, $3, $4)', [empresaA, vendaA.rows[0].id, clienteB.rows[0].id, 'Teste cross-tenant']), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_devolucoes_empresa_cliente');
    await assert.rejects(() => query('INSERT INTO devolucoes (empresa_id, venda_id, documento_fiscal_id, motivo) VALUES ($1, $2, $3, $4)', [empresaA, vendaA.rows[0].id, documentoB.rows[0].id, 'Teste documento cross-tenant']), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_devolucoes_empresa_documento');
    await assert.rejects(() => query('INSERT INTO gateway_cobrancas (empresa_id, provider, metodo, venda_id, valor) VALUES ($1, $2, $3, $4, $5)', [empresaA, 'teste', 'pix', vendaB.rows[0].id, 10]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_gateway_empresa_venda');
    await assert.rejects(() => query('INSERT INTO gateway_cobrancas (empresa_id, provider, metodo, conta_id, valor) VALUES ($1, $2, $3, $4, $5)', [empresaA, 'teste', 'pix', contaB.rows[0].id, 10]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_gateway_empresa_conta');
    await assert.rejects(() => query('INSERT INTO gateway_cobrancas (empresa_id, provider, metodo, lancamento_id, valor) VALUES ($1, $2, $3, $4, $5)', [empresaA, 'teste', 'pix', lancamentoB.rows[0].id, 10]), (error: any) => error?.code === '23503' && error?.constraint === 'fk_0142_gateway_empresa_lancamento');
    const cobrancaValida = await query('INSERT INTO gateway_cobrancas (empresa_id, provider, metodo, venda_id, conta_id, valor) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [empresaA, 'teste', 'pix', vendaA.rows[0].id, contaA.rows[0].id, 10]);
    assert.equal(cobrancaValida.rows.length, 1);
  } finally {
    if (ids.compraA) await query('DELETE FROM compras WHERE id = $1', [ids.compraA]).catch(() => undefined);
    if (ids.documentoA || ids.documentoB) await query('DELETE FROM documentos_fiscais WHERE id = ANY($1::int[])', [[ids.documentoA, ids.documentoB].filter(Boolean)]).catch(() => undefined);
    if (empresas.length) await query('DELETE FROM gateway_cobrancas WHERE empresa_id = ANY($1::int[])', [empresas]).catch(() => undefined);
    if (ids.vendaA || ids.vendaB) await query('DELETE FROM vendas WHERE id = ANY($1::int[])', [[ids.vendaA, ids.vendaB, ids.vendaB2].filter(Boolean)]).catch(() => undefined);
    if (empresas.length) {
      await query('DELETE FROM lancamentos_financeiros WHERE empresa_id = ANY($1::int[]) AND descricao LIKE $2', [empresas, `Lançamento B ${sufixo}%`]).catch(() => undefined);
      await query('DELETE FROM fornecedores WHERE empresa_id = ANY($1::int[])', [empresas]).catch(() => undefined);
      await query('DELETE FROM contas_financeiras WHERE empresa_id = ANY($1::int[])', [empresas]).catch(() => undefined);
      await query('DELETE FROM clientes WHERE empresa_id = ANY($1::int[])', [empresas]).catch(() => undefined);
      await query('DELETE FROM empresas WHERE id = ANY($1::int[])', [empresas]).catch(() => undefined);
    }
  }
});
