import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const skip = process.env.DATABASE_URL ? false : 'requer DATABASE_URL (job testes-postgres do CI)';

test('Propostas PostgreSQL adversarial: leitura, workflow, subitens e conversão respeitam tenant', { skip }, async () => {
  const { migrate, pool } = await import('../../src/db');
  const propostas = await import('../../src/propostas');
  const { criarAtor, novoCliente, novoProduto, reqDe, resFake, chamar, esperarErro } = await import('../_p1util');
  await migrate();
  assert.ok(pool, 'pool PostgreSQL deve estar configurado');
  const pg: any = pool;
  const query = async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
    pg.query(sql, [...params]) as Promise<{ rows: T[]; rowCount: number }>;
  const sufixo = randomUUID().replace(/-/g, '');
  const empresas: number[] = [];
  const propostaIds: number[] = [];

  try {
    for (let i = 0; i < 2; i += 1) {
      const cnpj = `${String(Date.now()).slice(-13)}${i + 1}`;
      const empresa = await query<{ id: number }>(
        'INSERT INTO empresas (nome, cnpj, ativo) VALUES ($1, $2, true) RETURNING id',
        [`Propostas adversarial ${i} ${sufixo}`, cnpj]
      );
      empresas.push(Number(empresa.rows[0].id));
    }
    const [empresaA, empresaB] = empresas;
    const atorA = await criarAtor(empresaA, 'gerente');
    const atorB = await criarAtor(empresaB, 'gerente');
    const clienteA = await novoCliente({ empresa_id: empresaA, nome: `Cliente A ${sufixo}` });
    const clienteB = await novoCliente({ empresa_id: empresaB, nome: `Cliente B ${sufixo}` });
    const produtoA = await novoProduto({ empresa_id: empresaA, sku: `PROP-A-${sufixo}`, nome: `Produto A ${sufixo}`, preco_venda: 100 });
    const produtoB = await novoProduto({ empresa_id: empresaB, sku: `PROP-B-${sufixo}`, nome: `Produto B ${sufixo}`, preco_venda: 200 });
    const validade = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);

    const propostaA = await chamar(
      propostas.criarProposta,
      reqDe({ cliente_id: Number(clienteA.id), valida_ate: validade, itens: [{ produto_id: Number(produtoA.id), quantidade: 1 }] }, { user: atorA }),
      201
    );
    const propostaB = await chamar(
      propostas.criarProposta,
      reqDe({ cliente_id: Number(clienteB.id), valida_ate: validade, itens: [{ produto_id: Number(produtoB.id), quantidade: 1 }] }, { user: atorB }),
      201
    );
    const idA = Number(propostaA.id);
    const idB = Number(propostaB.id);
    propostaIds.push(idA, idB);
    assert.equal(Number(propostaA.empresa_id), empresaA);
    assert.equal(Number(propostaB.empresa_id), empresaB);

    const negar = async (nome: string, fn: () => Promise<unknown>) => {
      await esperarErro(fn, 404);
      void nome;
    };

    // A não lê nem altera proposta, itens, eventos ou workflow de B.
    await negar('detalhe B', () => propostas.detalharProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('itens B', () => propostas.listarItens(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('eventos B', () => propostas.eventosProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('reescrever B', () => propostas.reescreverItens(reqDe({ itens: [{ produto_id: Number(produtoA.id), quantidade: 9 }] }, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('enviar B', () => propostas.enviarProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('aprovar B', () => propostas.aprovarProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('recusar B', () => propostas.recusarProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('cancelar B', () => propostas.cancelarProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));
    await negar('converter B', () => propostas.converterProposta(reqDe({}, { user: atorA, params: { id: idB } }), resFake().res));

    // B também não alcança a proposta A.
    await negar('detalhe A', () => propostas.detalharProposta(reqDe({}, { user: atorB, params: { id: idA } }), resFake().res));
    await negar('converter A', () => propostas.converterProposta(reqDe({}, { user: atorB, params: { id: idA } }), resFake().res));

    // A não injeta produto de B ao reescrever a própria proposta. A transação
    // deve fazer rollback e preservar o item original, não apagar parcialmente.
    await negar('produto B dentro da proposta A', () =>
      propostas.reescreverItens(
        reqDe({ itens: [{ produto_id: Number(produtoB.id), quantidade: 5 }] }, { user: atorA, params: { id: idA } }),
        resFake().res
      )
    );

    // B não cria proposta usando cliente A nem produto A.
    const antesB = await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM propostas WHERE empresa_id = $1', [empresaB]);
    await negar('cliente A na criação B', () =>
      propostas.criarProposta(
        reqDe({ cliente_id: Number(clienteA.id), valida_ate: validade, itens: [{ produto_id: Number(produtoB.id), quantidade: 1 }] }, { user: atorB }),
        resFake().res
      )
    );
    await negar('produto A na criação B', () =>
      propostas.criarProposta(
        reqDe({ cliente_id: Number(clienteB.id), valida_ate: validade, itens: [{ produto_id: Number(produtoA.id), quantidade: 1 }] }, { user: atorB }),
        resFake().res
      )
    );
    const depoisB = await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM propostas WHERE empresa_id = $1', [empresaB]);
    assert.equal(Number(depoisB.rows[0].n), Number(antesB.rows[0].n), 'tentativas negadas não criam proposta parcial');

    // Consolidação permite leitura dos dados B, nunca escrita ou conversão por A.
    const atorAConsolidado = {
      ...atorA,
      empresas: [empresaA, empresaB],
      empresa_sessao: empresaA,
      consolidar: true,
      pode_consolidar: true,
    };
    const leituraConsolidada = await chamar(
      propostas.detalharProposta,
      reqDe({}, { user: atorAConsolidado, params: { id: idB } })
    );
    assert.equal(Number(leituraConsolidada.id), idB);
    await chamar(propostas.listarItens, reqDe({}, { user: atorAConsolidado, params: { id: idB } }));
    await chamar(propostas.eventosProposta, reqDe({}, { user: atorAConsolidado, params: { id: idB } }));
    await negar('reescrever B consolidado', () =>
      propostas.reescreverItens(
        reqDe({ itens: [{ produto_id: Number(produtoB.id), quantidade: 2 }] }, { user: atorAConsolidado, params: { id: idB } }),
        resFake().res
      )
    );
    await negar('cancelar B consolidado', () =>
      propostas.cancelarProposta(reqDe({}, { user: atorAConsolidado, params: { id: idB } }), resFake().res)
    );

    // Confirma o estado persistido ANTES de preparar o cenário de conversão:
    // uma transição negada não pode ter alterado o status de B silenciosamente.
    const statusBAntesDaAprovacao = await query<{ status: string }>(
      'SELECT status FROM propostas WHERE id = $1 AND empresa_id = $2',
      [idB, empresaB]
    );
    assert.equal(statusBAntesDaAprovacao.rows[0]?.status, 'rascunho', 'tentativas negadas não alteram o status de B');

    // A proposta B aprovada também não pode ser convertida pelo consolidador A.
    await query("UPDATE propostas SET status = 'aprovada', valida_ate = CURRENT_DATE + 5 WHERE id = $1 AND empresa_id = $2", [idB, empresaB]);
    await negar('converter B consolidado', () =>
      propostas.converterProposta(reqDe({}, { user: atorAConsolidado, params: { id: idB } }), resFake().res)
    );

    // Estado final no PostgreSQL: pais, filhos e trilhas permanecem no tenant
    // correto; a proposta A conserva seus itens originais; nenhuma venda nasce.
    const pais = await query<{ id: number; empresa_id: number; status: string; total: number }>(
      'SELECT id, empresa_id, status, total FROM propostas WHERE id = ANY($1::int[]) ORDER BY id',
      [propostaIds]
    );
    assert.equal(pais.rows.length, 2);
    assert.equal(Number(pais.rows.find((x) => Number(x.id) === idA)?.empresa_id), empresaA);
    assert.equal(Number(pais.rows.find((x) => Number(x.id) === idB)?.empresa_id), empresaB);
    assert.equal(pais.rows.find((x) => Number(x.id) === idA)?.status, 'rascunho');
    assert.equal(pais.rows.find((x) => Number(x.id) === idB)?.status, 'aprovada');
    assert.equal(Number(pais.rows.find((x) => Number(x.id) === idA)?.total), 100);

    const filhos = await query<{ proposta_id: number; empresa_id: number; produto_id: number; quantidade: number }>(
      'SELECT proposta_id, empresa_id, produto_id, quantidade FROM proposta_itens WHERE proposta_id = ANY($1::int[]) ORDER BY proposta_id',
      [propostaIds]
    );
    assert.equal(filhos.rows.length, 2);
    assert.ok(filhos.rows.every((x) => Number(x.empresa_id) === (Number(x.proposta_id) === idA ? empresaA : empresaB)));
    assert.equal(Number(filhos.rows.find((x) => Number(x.proposta_id) === idA)?.produto_id), Number(produtoA.id));
    assert.equal(Number(filhos.rows.find((x) => Number(x.proposta_id) === idA)?.quantidade), 1);

    const eventos = await query<{ proposta_id: number; empresa_id: number }>(
      'SELECT proposta_id, empresa_id FROM proposta_eventos WHERE proposta_id = ANY($1::int[])',
      [propostaIds]
    );
    assert.ok(eventos.rows.length >= 2);
    assert.ok(eventos.rows.every((x) => Number(x.empresa_id) === (Number(x.proposta_id) === idA ? empresaA : empresaB)));

    const vendas = await query<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM vendas WHERE proposta_id = ANY($1::int[])',
      [propostaIds]
    );
    assert.equal(Number(vendas.rows[0].n), 0, 'nenhuma tentativa cross-tenant criou pedido');
  } finally {
    if (empresas.length) {
      await query('DELETE FROM itens_venda WHERE venda_id IN (SELECT id FROM vendas WHERE empresa_id = ANY($1::int[]))', [empresas]);
      await query('DELETE FROM proposta_itens WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM proposta_eventos WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM auditoria WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM operational_audit_events WHERE empresa_id = ANY($1::int[])', [empresas]);
      // A proposta referencia a venda e a venda referencia a proposta. Apagar
      // primeiro o pai comercial remove a referência inversa sem violar
      // propostas_convertida_tem_pedido caso uma regressão tenha convertido.
      await query('DELETE FROM propostas WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM vendas WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM clientes WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM produtos WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM usuarios WHERE empresa_id = ANY($1::int[])', [empresas]);
      await query('DELETE FROM empresas WHERE id = ANY($1::int[])', [empresas]);
    }
  }
});
