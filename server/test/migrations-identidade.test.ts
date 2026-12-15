// ============================================================================
// MIGRATION FORENSICS — regressão do critério de identidade/sequência.
// O runner identifica migration pelo NOME COMPLETO e ordena lexicalmente.
// O prefixo deve ser único e contíguo; aliases históricos são reconciliados
// por migration aditiva e não autorizam duplicidades no disco.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { auditarSequenciaMigrations, MIGRATION_ALIASES } from '../../scripts/migrations-identidade';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

const reais = readdirSync(new URL('../../db/migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

test('cadeia real: todos os prefixos são únicos e contíguos', () => {
  assert.deepEqual(auditarSequenciaMigrations(reais), []);
});

test('alias 0121→0144 está explícito; o arquivo antigo não permanece no disco', () => {
  assert.deepEqual(MIGRATION_ALIASES, {
    '0121_perf_busca_trigram_e_listagens.sql': '0144_perf_busca_trigram_e_listagens.sql',
  });
  assert.ok(reais.includes(MIGRATION_ALIASES['0121_perf_busca_trigram_e_listagens.sql']));
  assert.ok(!reais.includes('0121_perf_busca_trigram_e_listagens.sql'));
});

test('duplicidade NOVA de prefixo continua P0 (gate não foi relaxado)', () => {
  const nomes = [...reais, '0145_experimento_a.sql', '0145_experimento_b.sql'];
  const achados = auditarSequenciaMigrations(nomes);
  assert.ok(achados.some((a) => a.id === 'MIGRATION_PREFIXO_DUPLICADO' && a.severidade === 'P0'));
  assert.ok(achados.some((a) => a.mensagem.includes('0145')));
});

test('prefixo histórico antigo não recebe exceção após reconciliação', () => {
  const nomes = [...reais, '0121_terceiro_intruso.sql'];
  const achados = auditarSequenciaMigrations(nomes);
  assert.ok(achados.some((a) => a.id === 'MIGRATION_PREFIXO_DUPLICADO' && a.severidade === 'P0'));
});

test('buraco na sequência de prefixos distintos é P0', () => {
  const nomes = reais.filter((f) => !f.startsWith('0050_'));
  const achados = auditarSequenciaMigrations(nomes);
  assert.ok(achados.some((a) => a.id === 'MIGRATION_SEQUENCIA' && a.severidade === 'P0'));
});

test('arquivo sem prefixo numérico é P0', () => {
  const achados = auditarSequenciaMigrations([...reais, 'sem_numero.sql']);
  assert.ok(achados.some((a) => a.id === 'MIGRATION_NOME' && a.severidade === 'P0'));
});

test('ordem de entrada não importa: auditor ordena como o runner (lexical)', () => {
  const a = auditarSequenciaMigrations(reais);
  const b = auditarSequenciaMigrations([...reais].reverse());
  assert.deepEqual(a, b);
});

test('sequência limpa sem colisões não produz achado algum', () => {
  const limpa = ['0001_a.sql', '0002_b.sql', '0003_c.sql'];
  assert.deepEqual(auditarSequenciaMigrations(limpa), []);
});
