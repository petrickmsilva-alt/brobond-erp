import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const skip = process.env.DATABASE_URL ? false : 'requer DATABASE_URL (gate PostgreSQL real)';

test('Commerce: FKs compostas recusam sale de outra empresa em SQL direto', { skip }, async () => {
  const { migrate, query } = await import('../../src/db');
  await migrate();

  const sufixo = randomUUID().replace(/-/g, '').slice(0, 12);
  let empresaA: number | null = null;
  let empresaB: number | null = null;
  let usuarioB: number | null = null;
  const saleId = `sale-tenant-fk-${sufixo}`;
  try {
    const a = await query(
      'INSERT INTO empresas (nome, ativo) VALUES ($1, true) RETURNING id',
      [`Tenant A ${sufixo}`]
    );
    empresaA = Number(a.rows[0].id);
    const b = await query(
      'INSERT INTO empresas (nome, ativo) VALUES ($1, true) RETURNING id',
      [`Tenant B ${sufixo}`]
    );
    empresaB = Number(b.rows[0].id);
    const user = await query(
      "INSERT INTO usuarios (nome, email, perfil, empresa_id, ativo) VALUES ($1, $2, 'admin', $3, true) RETURNING id",
      [`Tenant B ${sufixo}`, `tenant-b-${sufixo}@example.test`, empresaB]
    );
    usuarioB = Number(user.rows[0].id);

    await query(
      `INSERT INTO sales (id, reference, quantity, amount_cents, currency, status, channel, external_order_id, usuario_id, empresa_id)
       VALUES ($1, $1, 1, 5000, 'BRL', 'PAID', 'MERCADOLIVRE', $2, $3, $4)`,
      [saleId, `EXT-${sufixo}`, usuarioB, empresaB]
    );

    await assert.rejects(
      () => query(
        `INSERT INTO commerce_pedidos (empresa_id, canal, pedido_externo, sale_id)
         VALUES ($1, 'MERCADOLIVRE', $2, $3)`,
        [empresaA, `CROSS-${sufixo}`, saleId]
      ),
      (error: any) => error?.code === '23503' && error?.constraint === 'fk_commerce_pedidos_empresa_sale'
    );

    const correto = await query(
      `INSERT INTO commerce_pedidos (empresa_id, canal, pedido_externo, sale_id)
       VALUES ($1, 'MERCADOLIVRE', $2, $3) RETURNING id`,
      [empresaB, `SAME-${sufixo}`, saleId]
    );
    assert.equal(correto.rows.length, 1, 'o vínculo dentro da mesma empresa continua permitido');

    const validas = await query(
      `SELECT count(*)::int AS n FROM pg_constraint
        WHERE conname = ANY($1::text[]) AND convalidated`,
      [[
        'fk_commerce_pedidos_empresa_sale',
        'fk_commerce_pedidos_empresa_venda',
        'fk_commerce_pedidos_empresa_cobranca',
        'fk_commerce_notificacoes_empresa_pedido',
        'fk_commerce_rastreio_empresa_venda',
        'fk_commerce_precos_empresa_produto',
        'fk_commerce_produtos_empresa_produto',
        'fk_commerce_publicacoes_empresa_produto',
        'fk_commerce_promocao_alvos_empresa_produto',
        'fk_commerce_promocao_alvos_empresa_promocao',
        'fk_commerce_reconciliacao_empresa_produto',
      ]]
    );
    assert.equal(Number(validas.rows[0].n), 11, 'as 11 FKs compostas devem estar validadas');

    await query('DELETE FROM sales WHERE id = $1', [saleId]);
    const desvinculado = await query(
      'SELECT empresa_id, sale_id FROM commerce_pedidos WHERE id = $1',
      [correto.rows[0].id]
    );
    assert.equal(Number(desvinculado.rows[0].empresa_id), empresaB, 'SET NULL não pode apagar o tenant');
    assert.equal(desvinculado.rows[0].sale_id, null, 'excluir a sale remove somente a referência opcional');
  } finally {
    if (empresaA !== null || empresaB !== null) {
      await query(
        'DELETE FROM commerce_pedidos WHERE empresa_id = ANY($1::int[])',
        [[empresaA, empresaB].filter((v): v is number => v !== null)]
      ).catch(() => undefined);
    }
    await query('DELETE FROM sales WHERE id = $1', [saleId]).catch(() => undefined);
    if (usuarioB !== null) await query('DELETE FROM usuarios WHERE id = $1', [usuarioB]).catch(() => undefined);
    if (empresaA !== null) await query('DELETE FROM empresas WHERE id = $1', [empresaA]).catch(() => undefined);
    if (empresaB !== null) await query('DELETE FROM empresas WHERE id = $1', [empresaB]).catch(() => undefined);
  }
});
