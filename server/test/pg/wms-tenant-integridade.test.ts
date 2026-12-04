import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const temBanco = Boolean(process.env.DATABASE_URL);
const skip = temBanco ? false : 'requer DATABASE_URL (job testes-postgres do CI)';

test('WMS PostgreSQL: FKs compostas impedem referências entre empresas em transferências e reservas', { skip }, async () => {
  const { migrate, pool } = await import('../../src/db');
  await migrate();
  assert.ok(pool, 'pool PostgreSQL deve estar configurado');
  const pg: any = pool;
  const sufixo = randomUUID().replace(/-/g, '');
  const empresas: number[] = [];
  const produtos: number[] = [];
  const locais: number[] = [];
  const transferencias: number[] = [];

  const query = async <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = []
  ): Promise<{ rows: T[]; rowCount: number }> => {
    const result = await pg.query(sql, [...params]);
    return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
  };

  try {
    for (const letra of ['A', 'B']) {
      const empresa = await query<{ id: number }>(
        `INSERT INTO empresas (nome, razao_social, ativo)
         VALUES ($1, $2, true) RETURNING id`,
        [`WMS ${letra} ${sufixo}`, `WMS ${letra} ${sufixo} LTDA`]
      );
      empresas.push(Number(empresa.rows[0].id));
    }

    for (let i = 0; i < 2; i += 1) {
      const produto = await query<{ id: number }>(
        `INSERT INTO produtos (empresa_id, sku, nome, preco_venda, ativo, exibir_site)
         VALUES ($1, $2, $3, 10, true, false) RETURNING id`,
        [empresas[i], `WMS-${i}-${sufixo}`, `Produto WMS ${i} ${sufixo}`]
      );
      produtos.push(Number(produto.rows[0].id));

      for (const [j, tipo] of ['loja', 'expedicao'].entries()) {
        const local = await query<{ id: number }>(
          `INSERT INTO locais (empresa_id, nome, tipo, ativo, padrao)
           VALUES ($1, $2, $3, true, $4) RETURNING id`,
          [empresas[i], `WMS-${i}-${j}-${sufixo}`, tipo, j === 0]
        );
        locais.push(Number(local.rows[0].id));
      }
    }

    const transferenciaA = await query<{ id: number }>(
      `INSERT INTO estoque_transferencias (empresa_id, origem_local_id, destino_local_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [empresas[0], locais[0], locais[1]]
    );
    transferencias.push(Number(transferenciaA.rows[0].id));

    const transferenciaB = await query<{ id: number }>(
      `INSERT INTO estoque_transferencias (empresa_id, origem_local_id, destino_local_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [empresas[1], locais[2], locais[3]]
    );
    transferencias.push(Number(transferenciaB.rows[0].id));

    // A transferência de A não pode usar um local de B como origem.
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_transferencias (empresa_id, origem_local_id, destino_local_id)
         VALUES ($1, $2, $3)`,
        [empresas[0], locais[2], locais[1]]
      ),
      (error: any) => error?.code === '23503'
    );

    // Um item de A não pode apontar para produto de B nem documento de B.
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_transferencia_itens (empresa_id, transferencia_id, produto_id, quantidade)
         VALUES ($1, $2, $3, 1)`,
        [empresas[0], transferencias[0], produtos[1]]
      ),
      (error: any) => error?.code === '23503'
    );
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_transferencia_itens (empresa_id, transferencia_id, produto_id, quantidade)
         VALUES ($1, $2, $3, 1)`,
        [empresas[0], transferencias[1], produtos[0]]
      ),
      (error: any) => error?.code === '23503'
    );

    // A trilha de A não pode apontar para o documento de B.
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_transferencia_eventos (empresa_id, transferencia_id, status_novo)
         VALUES ($1, $2, 'solicitada')`,
        [empresas[0], transferencias[1]]
      ),
      (error: any) => error?.code === '23503'
    );

    // Reservas não podem comprometer produto nem local pertencente a outro tenant.
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_reservas (empresa_id, produto_id, tipo, quantidade, status)
         VALUES ($1, $2, 'reserva', 1, 'ativa')`,
        [empresas[0], produtos[1]]
      ),
      (error: any) => error?.code === '23503'
    );
    await assert.rejects(
      () => query(
        `INSERT INTO estoque_reservas (empresa_id, produto_id, local_id, tipo, quantidade, status)
         VALUES ($1, $2, $3, 'reserva', 1, 'ativa')`,
        [empresas[0], produtos[0], locais[2]]
      ),
      (error: any) => error?.code === '23503'
    );

    // Escritas corretas dentro do tenant continuam permitidas.
    const item = await query<{ id: number }>(
      `INSERT INTO estoque_transferencia_itens (empresa_id, transferencia_id, produto_id, quantidade)
       VALUES ($1, $2, $3, 1) RETURNING id`,
      [empresas[0], transferencias[0], produtos[0]]
    );
    assert.ok(Number(item.rows[0].id) > 0);
    const reserva = await query<{ id: number }>(
      `INSERT INTO estoque_reservas (empresa_id, produto_id, local_id, tipo, quantidade, status)
       VALUES ($1, $2, $3, 'reserva', 1, 'ativa') RETURNING id`,
      [empresas[0], produtos[0], locais[0]]
    );
    assert.ok(Number(reserva.rows[0].id) > 0);
  } finally {
    if (empresas.length === 2) {
      await query(`DELETE FROM estoque_reservas WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM estoque_transferencia_eventos WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM estoque_transferencia_itens WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM estoque_transferencias WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM produtos WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM locais WHERE empresa_id = ANY($1::int[])`, [empresas]);
      await query(`DELETE FROM empresas WHERE id = ANY($1::int[])`, [empresas]);
    }
  }
});
