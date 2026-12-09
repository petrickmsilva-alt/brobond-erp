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
      () => query("INSERT INTO catalogo_eventos (catalogo_id, produto_id, tipo) VALUES ($1, $2, 'produto_visto')", [catalogoA, produtoB]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_produto_tenant_check'
    );
    await assert.rejects(
      () => query("INSERT INTO catalogo_eventos (catalogo_id, pedido_id, tipo) VALUES ($1, $2, 'pedido_enviado')", [catalogoA, vendaB]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_pedido_tenant_check'
    );
    await assert.rejects(
      () => query("INSERT INTO catalogo_eventos (catalogo_id, compartilhamento_id, tipo) VALUES ($1, $2, 'compartilhamento_acessado')", [catalogoA, shareB.rows[0].id]),
      (error: any) => error?.code === '23514' && error?.constraint === 'catalogo_eventos_compartilhamento_parent_check'
    );
    const eventoValido = await query(
      "INSERT INTO catalogo_eventos (catalogo_id, compartilhamento_id, produto_id, pedido_id, tipo) VALUES ($1, $2, $3, $4, 'produto_visto') RETURNING id",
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
