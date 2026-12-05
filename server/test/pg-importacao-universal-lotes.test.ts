import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const databaseUrl = process.env.DATABASE_URL;
const skip = databaseUrl ? false : 'requer DATABASE_URL (job testes-postgres do CI)';
const { planejarLotesImportacaoUniversal } = await import('../src/importacaoUniversalLotes');

test('lotes universais: planejamento é determinístico e respeita o tamanho', () => {
  const plano = planejarLotesImportacaoUniversal([
    { nome: 'Produtos', linhas: [{ linhaOrigem: 2 }, { linhaOrigem: 3 }] },
    { nome: 'Estoque', linhas: [{ linhaOrigem: 8 }, { linhaOrigem: 9 }, { linhaOrigem: 10 }] },
  ], 2);
  assert.deepEqual(plano.map((lote) => lote.referencias), [
    [{ aba: 'Produtos', linha: 2 }, { aba: 'Produtos', linha: 3 }],
    [{ aba: 'Estoque', linha: 8 }, { aba: 'Estoque', linha: 9 }],
    [{ aba: 'Estoque', linha: 10 }],
  ]);
  assert.deepEqual(plano.map((lote) => lote.numeroLote), [0, 1, 2]);
});

let db: typeof import('../src/db') | undefined;
let lotes: typeof import('../src/importacaoUniversalLotes') | undefined;
let sessaoId = randomUUID();
let sessaoParalelaId: string | null = null;
let empresaId = 0;
let usuarioId = 0;

test('lotes universais: enqueue idempotente, checkpoint por lote e retry são duráveis', { skip }, async () => {
  process.env.NODE_ENV = 'test';
  db = await import('../src/db');
  lotes = await import('../src/importacaoUniversalLotes');
  await db.migrate();
  // O fixture só precisa de FKs válidas; não presume que o primeiro tenant
  // por ID tenha um usuário diretamente associado a ele.
  const referencias = await db.query<{ empresa_id: number; usuario_id: number }>(
    `SELECT
       (SELECT id FROM empresas ORDER BY id LIMIT 1) AS empresa_id,
       (SELECT id FROM usuarios ORDER BY id LIMIT 1) AS usuario_id`,
  );
  empresaId = Number(referencias.rows[0]?.empresa_id);
  usuarioId = Number(referencias.rows[0]?.usuario_id);
  assert.ok(empresaId && usuarioId);
  await db.query(
    `INSERT INTO importacao_universal_sessoes
      (id, empresa_id, usuario_id, nome_arquivo, mime_type, tamanho_bytes, sha256, arquivo_original)
     VALUES ($1, $2, $3, 'lotes.csv', 'text/csv', 1, repeat('a', 64), $4)`,
    [sessaoId, empresaId, usuarioId, Buffer.from('x')],
  );

  const abas = [{ nome: 'Produtos', linhas: [{ linhaOrigem: 2 }, { linhaOrigem: 3 }, { linhaOrigem: 4 }] }];
  const primeira = await lotes!.criarLotesImportacaoUniversal({ sessaoId, empresaId, usuarioId, abas, tamanhoLote: 2, maxAttempts: 2 });
  const repetida = await lotes!.criarLotesImportacaoUniversal({ sessaoId, empresaId, usuarioId, abas, tamanhoLote: 2, maxAttempts: 2 });
  assert.equal(primeira.length, 2);
  assert.deepEqual(repetida.map((lote) => lote.id), primeira.map((lote) => lote.id));
  assert.equal((await lotes!.resumoLotesImportacaoUniversal(sessaoId, empresaId)).pendentes, 2);

  let falharUmaVez = true;
  let falhaObservada = false;
  for (let tentativa = 0; tentativa < 10 && !falhaObservada; tentativa++) {
    try {
      await lotes!.processarProximoLoteImportacaoUniversal(async (lote) => {
        if (lote.sessao_id !== sessaoId) return { ignorado: true };
        assert.equal(lote.referencias.length, 2);
        if (falharUmaVez) { falharUmaVez = false; throw new Error('falha transitória de linha'); }
        return { linhas: lote.total_linhas };
      }, { workerId: `import-test-a-${tentativa}`, leaseMs: 10_000 });
    } catch (error) {
      assert.match(String(error), /falha transitória/);
      falhaObservada = true;
    }
  }
  assert.equal(falhaObservada, true);
  let resumo = await lotes!.resumoLotesImportacaoUniversal(sessaoId, empresaId);
  assert.equal(resumo.falhos, 1);
  await db.query('UPDATE async_jobs SET disponivel_em = clock_timestamp() WHERE idempotency_key LIKE $1', [`${sessaoId}:lote:%`]);
  let concluido = false;
  for (let tentativa = 0; tentativa < 10 && !concluido; tentativa++) {
    await lotes!.processarProximoLoteImportacaoUniversal(async (lote) => ({ linhas: lote.total_linhas }), { workerId: `import-test-b-${tentativa}`, leaseMs: 10_000 });
    concluido = (await lotes!.resumoLotesImportacaoUniversal(sessaoId, empresaId)).concluidos === 2;
  }
  assert.equal(concluido, true);
  resumo = await lotes!.resumoLotesImportacaoUniversal(sessaoId, empresaId);
  assert.equal(resumo.concluidos, 2);
  assert.equal(resumo.pendentes, 0);
  assert.equal(resumo.falhos, 0);

  // Dois lotes disponíveis não podem iniciar simultaneamente no mesmo processo.
  sessaoParalelaId = randomUUID();
  await db.query(
    `INSERT INTO importacao_universal_sessoes
      (id, empresa_id, usuario_id, nome_arquivo, mime_type, tamanho_bytes, sha256, arquivo_original)
     VALUES ($1, $2, $3, 'concorrencia.csv', 'text/csv', 1, repeat('b', 64), $4)`,
    [sessaoParalelaId, empresaId, usuarioId, Buffer.from('y')],
  );
  const paralelos = await lotes!.criarLotesImportacaoUniversal({
    sessaoId: sessaoParalelaId, empresaId, usuarioId,
    abas: [{ nome: 'Produtos', linhas: [{ linhaOrigem: 2 }, { linhaOrigem: 3 }] }],
    tamanhoLote: 1,
  });
  assert.equal(paralelos.length, 2);

  let sinalizarInicio!: () => void;
  const iniciou = new Promise<void>((resolve) => { sinalizarInicio = resolve; });
  let liberarLote!: () => void;
  const bloqueio = new Promise<void>((resolve) => { liberarLote = resolve; });
  const primeiroWorker = lotes!.processarProximoLoteImportacaoUniversal(async (lote) => {
    assert.equal(lote.sessao_id, sessaoParalelaId);
    sinalizarInicio();
    await bloqueio;
    return { lote: lote.numero_lote };
  }, { workerId: 'import-single-flight-a', leaseMs: 10_000 });

  await iniciou;
  let segundoHandlerExecutado = false;
  const segundoWorker = await lotes!.processarProximoLoteImportacaoUniversal(async () => {
    segundoHandlerExecutado = true;
    return { indevido: true };
  }, { workerId: 'import-single-flight-b', leaseMs: 10_000 });
  assert.equal(segundoWorker, false);
  assert.equal(segundoHandlerExecutado, false);

  liberarLote();
  assert.equal(await primeiroWorker, true);
  const resumoParalelo = await lotes!.resumoLotesImportacaoUniversal(sessaoParalelaId, empresaId);
  assert.equal(resumoParalelo.concluidos, 1);
  assert.equal(resumoParalelo.pendentes, 1);
});

after(async () => {
  if (!db || !empresaId) return;
  await db.query('DELETE FROM importacao_universal_sessoes WHERE id = $1 AND empresa_id = $2', [sessaoId, empresaId]);
  if (sessaoParalelaId) {
    await db.query('DELETE FROM importacao_universal_sessoes WHERE id = $1 AND empresa_id = $2', [sessaoParalelaId, empresaId]);
    await db.query("DELETE FROM async_jobs WHERE tipo = 'importacao.universal.lote' AND payload->>'sessaoId' = $1", [sessaoParalelaId]);
  }
  await db.query("DELETE FROM async_jobs WHERE tipo = 'importacao.universal.lote' AND payload->>'sessaoId' = $1", [sessaoId]);
  await db.pool?.end();
});
