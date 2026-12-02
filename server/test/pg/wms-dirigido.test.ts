import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

if (!process.env.DATABASE_URL) throw new Error('WMS dirigido requer PostgreSQL real');
process.env.NODE_ENV = 'test';
const { migrate, pool } = await import('../../src/db');
await migrate();
const { criarOndaWms, liberarOndaWms, reivindicarTarefaWms, concluirTarefaWms } = await import('../../src/wmsDirigido');
after(async () => { await pool?.end(); });

 test('PG WMS: onda idempotente, tenant isolado, claim concorrente e conclusão fenced', async () => {
  assert.ok(pool);
  const suffix = randomUUID().slice(0, 8);
  const company = Number((await pool.query('INSERT INTO empresas(nome,ativo) VALUES($1,true) RETURNING id', [`WMS A ${suffix}`])).rows[0].id);
  const otherCompany = Number((await pool.query('INSERT INTO empresas(nome,ativo) VALUES($1,true) RETURNING id', [`WMS B ${suffix}`])).rows[0].id);
  const userA = Number((await pool.query("INSERT INTO usuarios(nome,email,perfil,ativo,empresa_id) VALUES('WMS A',$1,'admin',true,$2) RETURNING id", [`wms-a-${suffix}@example.invalid`, company])).rows[0].id);
  const userB = Number((await pool.query("INSERT INTO usuarios(nome,email,perfil,ativo,empresa_id) VALUES('WMS B',$1,'admin',true,$2) RETURNING id", [`wms-b-${suffix}@example.invalid`, otherCompany])).rows[0].id);
  const product = Number((await pool.query("INSERT INTO produtos(empresa_id,sku,nome,ativo) VALUES($1,$2,'Produto WMS',true) RETURNING id", [company, `WMS-${suffix}`])).rows[0].id);
  const foreignProduct = Number((await pool.query("INSERT INTO produtos(empresa_id,sku,nome,ativo) VALUES($1,$2,'Produto estrangeiro',true) RETURNING id", [otherCompany, `WMS-X-${suffix}`])).rows[0].id);
  const parent = Number((await pool.query("INSERT INTO locais(empresa_id,nome,tipo,ativo,nivel_wms) VALUES($1,'Armazém A','armazem',true,'armazem') RETURNING id", [company])).rows[0].id);
  const parentB = Number((await pool.query("INSERT INTO locais(empresa_id,nome,tipo,ativo,nivel_wms) VALUES($1,'Armazém B','armazem',true,'armazem') RETURNING id", [otherCompany])).rows[0].id);
  const source = Number((await pool.query("INSERT INTO locais(empresa_id,nome,tipo,ativo,nivel_wms,local_pai_id) VALUES($1,'A-01','armazem',true,'endereco',$2) RETURNING id", [company, parent])).rows[0].id);
  const sourceB = Number((await pool.query("INSERT INTO locais(empresa_id,nome,tipo,ativo,nivel_wms,local_pai_id) VALUES($1,'B-01','armazem',true,'endereco',$2) RETURNING id", [otherCompany, parentB])).rows[0].id);
  const waveInput = { empresaId: company, usuarioId: userA, tipo: 'picking' as const, nome: 'Onda A', idempotencyKey: `wave-${suffix}`, tarefas: [
    { tipo: 'picking' as const, produtoId: product, quantidade: 2, origemLocalId: source, idempotencyKey: `task-1-${suffix}` },
    { tipo: 'picking' as const, produtoId: product, quantidade: 1, origemLocalId: source, idempotencyKey: `task-2-${suffix}` },
  ] };
  const created = await criarOndaWms(waveInput);
  const replay = await criarOndaWms(waveInput);
  assert.equal(created.idempotente, false);
  assert.equal(replay.id, created.id);
  assert.equal(replay.idempotente, true);
  assert.equal(replay.tarefas.length, 2);
  await assert.rejects(() => criarOndaWms({ ...waveInput, empresaId: otherCompany, usuarioId: userB, tarefas: [{ tipo: 'picking', produtoId: foreignProduct, quantidade: 1, origemLocalId: source, idempotencyKey: `foreign-${suffix}` }] }), (e: any) => e.status === 409);
  const foreignWave = await criarOndaWms({ ...waveInput, empresaId: otherCompany, usuarioId: userB, idempotencyKey: `other-wave-${suffix}`, tarefas: [{ tipo: 'picking', produtoId: foreignProduct, quantidade: 1, origemLocalId: sourceB, idempotencyKey: `other-task-${suffix}` }] });
  assert.notEqual(foreignWave.id, created.id);
  await liberarOndaWms(company, created.id);
  const claims = await Promise.all([reivindicarTarefaWms({ empresaId: company, usuarioId: userA }), reivindicarTarefaWms({ empresaId: company, usuarioId: userA })]);
  assert.equal(claims.filter(Boolean).length, 2);
  assert.notEqual(claims[0]?.id, claims[1]?.id);
  const nothing = await reivindicarTarefaWms({ empresaId: company, usuarioId: userA });
  assert.equal(nothing, null);
  await concluirTarefaWms({ empresaId: company, tarefaId: claims[0]!.id });
  await assert.rejects(() => concluirTarefaWms({ empresaId: company, tarefaId: claims[0]!.id }), (e: any) => e.status === 409);
  const mid = (await pool.query('SELECT status FROM wms_ondas WHERE id=$1 AND empresa_id=$2', [created.id, company])).rows[0];
  assert.equal(mid.status, 'em_execucao');
  await concluirTarefaWms({ empresaId: company, tarefaId: claims[1]!.id });
  const done = (await pool.query('SELECT status FROM wms_ondas WHERE id=$1 AND empresa_id=$2', [created.id, company])).rows[0];
  assert.equal(done.status, 'concluida');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM wms_tarefas WHERE empresa_id=$1 AND onda_id=$2', [otherCompany, created.id])).rows[0].n, 0);
});
