import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const temBanco = Boolean(process.env.DATABASE_URL);
const skip = temBanco ? false : 'requer DATABASE_URL (job testes-postgres do CI)';

type Ator = { id: number; name: string; perfil: 'admin'; empresa_id: number; empresas: number[] };
type Handler = (req: any, res: any) => Promise<unknown>;

function request(actor: Ator, params: Record<string, unknown> = {}, body: Record<string, unknown> = {}) {
  return { user: actor, params, body, query: {}, headers: {}, ip: '127.0.0.1' } as any;
}

function response() {
  const out: any = { statusCode: 200, body: null };
  out.status = (code: number) => { out.statusCode = code; return out; };
  out.json = (body: unknown) => { out.body = body; return out; };
  return out;
}

async function chamar(handler: Handler, actor: Ator, params: Record<string, unknown> = {}, body: Record<string, unknown> = {}) {
  const res = response();
  await handler(request(actor, params, body), res);
  return res.body;
}

async function negar404(handler: Handler, actor: Ator, id: number, body: Record<string, unknown> = {}) {
  await assert.rejects(
    () => chamar(handler, actor, { id: String(id) }, body),
    (error: any) => Number(error?.status ?? error?.statusCode) === 404
  );
}

test('Estoque PostgreSQL adversarial: transferências, inventários e estornos não cruzam tenants', { skip }, async () => {
  const { migrate, pool } = await import('../../src/db');
  const transferencias = await import('../../src/estoqueTransferencia');
  const estoque = await import('../../src/estoque');
  await migrate();
  assert.ok(pool, 'pool PostgreSQL deve estar configurado');
  const pg: any = pool;
  const query = async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
    pg.query(sql, [...params]) as Promise<{ rows: T[]; rowCount: number }>;
  const sufixo = randomUUID().replace(/-/g, '');
  const empresas: number[] = [];
  const locais: number[] = [];
  const produtos: number[] = [];
  const transferenciasIds: number[] = [];
  const inventariosIds: number[] = [];
  const movimentosIds: number[] = [];
  const reservasIds: number[] = [];

  try {
    for (const letra of ['A', 'B']) {
      const empresa = await query<{ id: number }>(
        'INSERT INTO empresas (nome, razao_social, ativo) VALUES ($1, $2, true) RETURNING id',
        [`Estoque adversarial ${letra} ${sufixo}`, `Estoque adversarial ${letra} ${sufixo} LTDA`]
      );
      empresas.push(Number(empresa.rows[0].id));
    }

    const atores: Ator[] = [];
    for (let i = 0; i < 2; i += 1) {
      const empresaId = empresas[i];
      const usuario = await query<{ id: number }>(
        "INSERT INTO usuarios (nome, email, perfil, empresa_id, ativo) VALUES ($1, $2, 'admin', $3, true) RETURNING id",
        [`Admin Estoque ${i} ${sufixo}`, `estoque-${i}-${sufixo}@brobond.test`, empresaId]
      );
      const usuarioId = Number(usuario.rows[0].id);
      await query(
        'INSERT INTO usuario_empresas (usuario_id, empresa_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [usuarioId, empresaId]
      );
      atores.push({ id: usuarioId, name: `Admin Estoque ${i}`, perfil: 'admin', empresa_id: empresaId, empresas: [empresaId] });
    }
    const [atorA, atorB] = atores;

    for (let i = 0; i < 2; i += 1) {
      const empresaId = empresas[i];
      const produto = await query<{ id: number }>(
        'INSERT INTO produtos (empresa_id, sku, nome, preco_venda, custo, ativo) VALUES ($1, $2, $3, 50, 20, true) RETURNING id',
        [empresaId, `EST-ADV-${i}-${sufixo}`, `Produto Estoque ${i} ${sufixo}`]
      );
      produtos.push(Number(produto.rows[0].id));
      for (const nome of ['origem', 'destino']) {
        const local = await query<{ id: number }>(
          'INSERT INTO locais (empresa_id, nome, tipo, ativo, padrao) VALUES ($1, $2, $3, true, $4) RETURNING id',
          [empresaId, `${nome}-${i}-${sufixo}`, nome === 'origem' ? 'expedicao' : 'loja', nome === 'origem']
        );
        locais.push(Number(local.rows[0].id));
      }
    }

    await query(
      'INSERT INTO estoques (empresa_id, produto_id, tamanho_id, local, local_id, quantidade) VALUES ($1, $2, NULL, $3, $4, 10)',
      [empresas[0], produtos[0], `origem-0-${sufixo}`, locais[0]]
    );

    // Cada empresa cria seu próprio documento; IDs conhecidos não autorizam acesso cruzado.
    const transferenciaA = await chamar(transferencias.criarTransferencia, atorA, {}, {
      origem_local_id: locais[0], destino_local_id: locais[1],
      itens: [{ produto_id: produtos[0], quantidade: 2 }],
    });
    const transferenciaB = await chamar(transferencias.criarTransferencia, atorB, {}, {
      origem_local_id: locais[2], destino_local_id: locais[3],
      itens: [{ produto_id: produtos[1], quantidade: 1 }],
    });
    const transferenciaAId = Number(transferenciaA.id);
    const transferenciaBId = Number(transferenciaB.id);
    transferenciasIds.push(transferenciaAId, transferenciaBId);
    assert.equal(transferenciaA.status, 'solicitada');
    assert.equal(transferenciaB.status, 'solicitada');

    // Prepara o saldo esperado ANTES de qualquer tentativa negada. Assim,
    // nenhuma escrita indevida pode ser mascarada por uma correção posterior.
    const movA = await query<{ id: number }>(
      "INSERT INTO movimentacoes (empresa_id, tipo, produto_id, tamanho_id, local, local_id, quantidade, motivo, usuario_id) VALUES ($1, 'entrada', $2, NULL, $3, $4, 1, 'Movimento de teste tenant', $5) RETURNING id",
      [empresas[0], produtos[0], `origem-0-${sufixo}`, locais[0], atorA.id]
    );
    const movimentoAId = Number(movA.rows[0].id);
    movimentosIds.push(movimentoAId);
    await query(
      'UPDATE estoques SET quantidade = 11 WHERE empresa_id = $1 AND produto_id = $2 AND local_id = $3',
      [empresas[0], produtos[0], locais[0]]
    );

    await negar404(transferencias.detalharTransferencia, atorB, transferenciaAId);
    await negar404(transferencias.aprovarTransferencia, atorB, transferenciaAId);
    await negar404(transferencias.expedirTransferencia, atorB, transferenciaAId);
    await negar404(transferencias.receberTransferencia, atorB, transferenciaAId);
    await negar404(transferencias.cancelarTransferencia, atorB, transferenciaAId, { motivo: 'Tentativa cross-tenant' });
    await negar404(transferencias.detalharTransferencia, atorA, transferenciaBId);

    await assert.rejects(
      () => chamar(transferencias.criarTransferencia, atorB, {}, {
        origem_local_id: locais[0], destino_local_id: locais[1],
        itens: [{ produto_id: produtos[1], quantidade: 1 }],
      }),
      (error: any) => Number(error?.status ?? error?.statusCode) === 404
    );

    // Inventários e itens reais de cada empresa.
    const inventarios: number[] = [];
    const itensInventario: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      const empresaId = empresas[i];
      const inv = await query<{ id: number }>(
        "INSERT INTO inventarios (empresa_id, local, local_id, status, aberto_por) VALUES ($1, $2, $3, 'aberto', $4) RETURNING id",
        [empresaId, `origem-${i}-${sufixo}`, locais[i * 2], atores[i].name]
      );
      const inventarioId = Number(inv.rows[0].id);
      inventarios.push(inventarioId);
      inventariosIds.push(inventarioId);
      const item = await query<{ id: number }>(
        'INSERT INTO itens_inventario (empresa_id, inventario_id, produto_id, tamanho_id, saldo_sistema, contado, diferenca) VALUES ($1, $2, $3, NULL, 10, NULL, 0) RETURNING id',
        [empresaId, inventarioId, produtos[i]]
      );
      itensInventario.push(Number(item.rows[0].id));
    }

    await negar404(estoque.getInventarioDetalhe, atorB, inventarios[0]);
    await negar404(estoque.listItensInventario, atorB, inventarios[0]);
    await negar404(estoque.updateItensInventario, atorB, inventarios[0], { itens: [{ id: itensInventario[0], contado: 0 }] });
    await negar404(estoque.conferirContagemCiclica, atorB, inventarios[0]);
    await negar404(estoque.aprovarContagemCiclica, atorB, inventarios[0]);
    await negar404(estoque.cancelarContagemCiclica, atorB, inventarios[0]);
    await negar404(estoque.fecharInventario, atorB, inventarios[0]);

    // A também não pode injetar o ID do item de inventário de B no inventário A.
    await assert.rejects(
      () => chamar(estoque.updateItensInventario, atorA, { id: String(inventarios[0]) }, { itens: [{ id: itensInventario[1], contado: 0 }] }),
      (error: any) => Number(error?.status ?? error?.statusCode) === 404
    );

    await negar404(estoque.estornarMovimentacao, atorB, movimentoAId);

    const movB = await query<{ id: number }>(
      "INSERT INTO movimentacoes (empresa_id, tipo, produto_id, tamanho_id, local, local_id, quantidade, motivo, usuario_id) VALUES ($1, 'entrada', $2, NULL, $3, $4, 1, 'Movimento de teste tenant B', $5) RETURNING id",
      [empresas[1], produtos[1], `origem-1-${sufixo}`, locais[2], atorB.id]
    );
    movimentosIds.push(Number(movB.rows[0].id));
    await negar404(estoque.estornarMovimentacao, atorA, Number(movB.rows[0].id));

    // Reservas também são tenant-scoped: B não reserva produto/local de A
    // nem libera uma reserva cujo ID pertence a A.
    const reservaA = await chamar(transferencias.criarReserva, atorA, {}, {
      produto_id: produtos[0], local_id: locais[0], quantidade: 1, tipo: 'reserva',
    });
    const reservaAId = Number(reservaA.id);
    reservasIds.push(reservaAId);
    await assert.rejects(
      () => chamar(transferencias.criarReserva, atorB, {}, {
        produto_id: produtos[0], local_id: locais[0], quantidade: 1, tipo: 'reserva',
      }),
      (error: any) => Number(error?.status ?? error?.statusCode) === 404
    );
    await negar404(transferencias.liberarReserva, atorB, reservaAId);

    // Verificação do estado persistido após todas as tentativas negadas.
    const docs = await query<{ id: number; empresa_id: number; status: string }>(
      'SELECT id, empresa_id, status FROM estoque_transferencias WHERE id = ANY($1::int[]) ORDER BY id',
      [transferenciasIds]
    );
    assert.equal(docs.rows.length, 2);
    assert.ok(docs.rows.every((row) => row.status === 'solicitada'));
    assert.ok(docs.rows.every((row) => Number(row.empresa_id) === (Number(row.id) === transferenciaAId ? empresas[0] : empresas[1])));

    const invs = await query<{ id: number; empresa_id: number; status: string }>(
      'SELECT id, empresa_id, status FROM inventarios WHERE id = ANY($1::int[]) ORDER BY id',
      [inventariosIds]
    );
    assert.equal(invs.rows.length, 2);
    assert.ok(invs.rows.every((row) => row.status === 'aberto'));
    assert.ok(invs.rows.every((row) => Number(row.empresa_id) === (Number(row.id) === inventarios[0] ? empresas[0] : empresas[1])));

    const itens = await query<{ id: number; empresa_id: number; contado: number | null }>(
      'SELECT id, empresa_id, contado FROM itens_inventario WHERE id = ANY($1::int[]) ORDER BY id',
      [itensInventario]
    );
    assert.equal(itens.rows.length, 2);
    assert.ok(itens.rows.every((row) => row.contado === null));
    assert.ok(itens.rows.every((row) => Number(row.empresa_id) === (Number(row.id) === itensInventario[0] ? empresas[0] : empresas[1])));

    const movimentos = await query<{ id: number; empresa_id: number; estornado: boolean }>(
      'SELECT id, empresa_id, estornado FROM movimentacoes WHERE id = ANY($1::int[]) ORDER BY id',
      [movimentosIds]
    );
    assert.equal(movimentos.rows.length, 2);
    assert.ok(movimentos.rows.every((row) => row.estornado === false));
    assert.ok(movimentos.rows.every((row) => Number(row.empresa_id) === (Number(row.id) === movimentoAId ? empresas[0] : empresas[1])));

    const reservas = await query<{ id: number; empresa_id: number; status: string }>(
      'SELECT id, empresa_id, status FROM estoque_reservas WHERE id = ANY($1::int[])',
      [reservasIds]
    );
    assert.equal(reservas.rows.length, 1);
    assert.equal(reservas.rows[0].status, 'ativa');
    assert.equal(Number(reservas.rows[0].empresa_id), empresas[0]);

    const saldoA = await query<{ quantidade: number }>(
      'SELECT quantidade FROM estoques WHERE empresa_id = $1 AND produto_id = $2 AND local_id = $3',
      [empresas[0], produtos[0], locais[0]]
    );
    assert.equal(Number(saldoA.rows[0].quantidade), 11, 'tentativas negadas não podem alterar o saldo de A');
  } finally {
    if (empresas.length) {
      await query('DELETE FROM movimentacoes WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM estoque_reservas WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM itens_inventario WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM inventarios WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM estoque_transferencia_eventos WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM estoque_transferencia_itens WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM estoque_transferencias WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM estoques WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM produtos WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM locais WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM usuario_empresas WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM usuarios WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM empresas WHERE id = ANY($1::int[])', [empresas]);
    }
  }
});
