// ============================================================================
// DUAL-TRACK PRISMA × SQL — o Prisma não pode divergir do schema do ERP.
// ----------------------------------------------------------------------------
// Fonte de verdade: db/schema.sql + db/migrations/*.sql, aplicados no boot por
// server/src/db.ts. O Prisma é um bounded context técnico do commerce: seus
// modelos mapeiam tabelas que o ERP JÁ criou, e cada migration Prisma precisa
// de um espelho em db/migrations com o MESMO SQL (o boot e o `prisma migrate
// deploy` chegam ao mesmo estado).
//
// Este teste é a trava contra as duas divergências que já existiram:
//   • migration Prisma sem espelho (20261005130000_unified_order);
//   • coluna declarada no modelo Prisma que o ERP não cria (`tenant_id` em
//     sales/sale_items).
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const ler = (relativo: string) => readFileSync(path.join(RAIZ, relativo), 'utf8');

const sqlSemComentarios = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const prismaSemComentarios = (fonte: string) => fonte.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
const limpo = (identificador: string) => identificador.replace(/"/g, '').replace(/^.*\./, '');
const RESTRICOES = new Set(['PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'CONSTRAINT', 'EXCLUDE', 'LIKE']);

/** Comandos SQL normalizados (sem comentários, sem quebras): `;` fora de strings e de blocos `$$`. */
function comandos(sql: string): string[] {
  const partes: string[] = [];
  let atual = '';
  let emString = false;
  let emDollar = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (!emString && !emDollar && sql.startsWith('$$', i)) {
      emDollar = true;
      atual += '$$';
      i++;
      continue;
    }
    if (emDollar && sql.startsWith('$$', i)) {
      emDollar = false;
      atual += '$$';
      i++;
      continue;
    }
    if (!emDollar && c === "'") {
      emString = !emString;
      atual += c;
      continue;
    }
    if (!emString && !emDollar && c === ';') {
      partes.push(atual);
      atual = '';
      continue;
    }
    atual += c;
  }
  if (atual.trim()) partes.push(atual);
  return partes.map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);
}

const diretoriosPrisma = () =>
  readdirSync(path.join(RAIZ, 'prisma/migrations')).filter((d) => statSync(path.join(RAIZ, 'prisma/migrations', d)).isDirectory());
const arquivosSql = () => readdirSync(path.join(RAIZ, 'db/migrations')).filter((f) => f.endsWith('.sql'));
/** Espelho de uma migration Prisma: `db/migrations/NNNN_<mesmo nome>.sql`. */
const espelhoDe = (diretorio: string, sql: string[]) => sql.find((f) => new RegExp(`^\\d+_${diretorio.replace(/^\d+_/, '')}\\.sql$`).test(f));

/** Divide o corpo de um CREATE TABLE nas definições de nível superior. */
function dividirTopo(corpo: string): string[] {
  const partes: string[] = [];
  let atual = '';
  let profundidade = 0;
  for (const c of corpo) {
    if (c === '(') profundidade++;
    else if (c === ')') profundidade--;
    else if (c === ',' && profundidade === 0) {
      partes.push(atual);
      atual = '';
      continue;
    }
    atual += c;
  }
  if (atual.trim()) partes.push(atual);
  return partes;
}

/** Tabela → colunas, a partir de db/schema.sql + db/migrations/*.sql. */
function colunasDoSql(): Map<string, Set<string>> {
  const tabelas = new Map<string, Set<string>>();
  const garantir = (tabela: string) => {
    if (!tabelas.has(tabela)) tabelas.set(tabela, new Set());
    return tabelas.get(tabela)!;
  };
  const migracoes = readdirSync(path.join(RAIZ, 'db/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => `db/migrations/${f}`);
  for (const fonte of ['db/schema.sql', ...migracoes]) {
    const sql = sqlSemComentarios(ler(fonte));
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[A-Za-z0-9_.]+"?)\s*\(([\s\S]*?)\)\s*;/gi)) {
      const colunas = garantir(limpo(m[1]));
      for (const definicao of dividirTopo(m[2])) {
        const primeiro = (definicao.trim().split(/\s+/)[0] ?? '').replace(/"/g, '');
        if (!primeiro || RESTRICOES.has(primeiro.toUpperCase())) continue;
        colunas.add(primeiro.toLowerCase());
      }
    }
    // ALTER TABLE ... ADD/DROP/RENAME COLUMN: vale a última tabela vista.
    let tabelaAtual: string | null = null;
    const re = /ALTER\s+TABLE\s+(?:ONLY\s+)?("?[A-Za-z0-9_.]+"?)|\b(ADD|DROP|RENAME)\s+COLUMN\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?("?[A-Za-z0-9_]+"?)(?:\s+TO\s+("?[A-Za-z0-9_]+"?))?/gi;
    for (const m of sql.matchAll(re)) {
      if (m[1]) {
        tabelaAtual = limpo(m[1]);
        continue;
      }
      if (!tabelaAtual) continue;
      const colunas = garantir(tabelaAtual);
      const coluna = limpo(m[3]).toLowerCase();
      const operacao = m[2].toUpperCase();
      if (operacao === 'ADD') colunas.add(coluna);
      else if (operacao === 'DROP') colunas.delete(coluna);
      else if (m[4]) {
        colunas.delete(coluna);
        colunas.add(limpo(m[4]).toLowerCase());
      }
    }
  }
  return tabelas;
}

/** Modelos do schema.prisma: tabela mapeada + colunas declaradas. */
function modelosPrisma(): { modelo: string; tabela: string; colunas: string[] }[] {
  const fonte = prismaSemComentarios(ler('prisma/schema.prisma'));
  const modelos = [...fonte.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
  const enums = new Set([...fonte.matchAll(/^enum\s+(\w+)\s*\{/gm)].map((m) => m[1]));
  const escalares = new Set(['String', 'Int', 'Boolean', 'DateTime', 'Decimal', 'Json', 'BigInt', 'Float', 'Bytes']);
  const resultado: { modelo: string; tabela: string; colunas: string[] }[] = [];
  for (const m of fonte.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const corpo = m[2];
    const map = /@@map\("([^"]+)"\)/.exec(corpo);
    const colunas: string[] = [];
    for (const linha of corpo.split('\n')) {
      const l = linha.trim();
      if (!l || l.startsWith('@@')) continue;
      const campo = /^(\w+)\s+(\w+)(\[\])?\??\s*(.*)$/.exec(l);
      if (!campo) continue;
      const [, nome, tipo, lista, resto] = campo;
      // Relação (objeto/lista de outro modelo) não é coluna.
      if (lista || modelos.includes(tipo) || /@relation\b/.test(resto)) continue;
      if (!escalares.has(tipo) && !enums.has(tipo)) continue;
      const coluna = /@map\("([^"]+)"\)/.exec(resto);
      colunas.push((coluna ? coluna[1] : nome).toLowerCase());
    }
    resultado.push({ modelo: m[1], tabela: (map ? map[1] : m[1]).toLowerCase(), colunas });
  }
  return resultado;
}

test('toda migration Prisma tem espelho em db/migrations (dual-track)', () => {
  const prisma = diretoriosPrisma();
  const sql = arquivosSql();
  assert.ok(prisma.length > 0, 'o bounded context Prisma precisa ter migrations');
  const semEspelho = prisma.filter((dir) => !espelhoDe(dir, sql));
  assert.deepEqual(
    semEspelho,
    [],
    `migration Prisma sem espelho em db/migrations: ${semEspelho.join(', ')}. ` +
      'O boot do ERP aplica só db/migrations; o que existe só no Prisma diverge do banco real.',
  );
});

test('o espelho contém todos os comandos da migration Prisma (mesmo SQL)', () => {
  const sql = arquivosSql();
  const divergentes: string[] = [];
  for (const dir of diretoriosPrisma()) {
    const espelho = espelhoDe(dir, sql);
    if (!espelho) continue; // coberto pelo teste anterior
    const doPrisma = comandos(sqlSemComentarios(ler(`prisma/migrations/${dir}/migration.sql`)));
    const doEspelho = new Set(comandos(sqlSemComentarios(ler(`db/migrations/${espelho}`))));
    const faltando = doPrisma.filter((c) => !doEspelho.has(c));
    if (faltando.length) divergentes.push(`${dir} → ${espelho}: ${faltando.length} comando(s) só no Prisma (ex.: ${faltando[0].slice(0, 90)}…)`);
  }
  assert.deepEqual(
    divergentes,
    [],
    `espelho incompleto: ${divergentes.join(' | ')}. ` +
      'O espelho pode ter comentários e blocos repetidos a mais, nunca um comando a menos.',
  );
});

test('nenhuma coluna declarada no Prisma está ausente no SQL do ERP', () => {
  const tabelas = colunasDoSql();
  const faltando: string[] = [];
  for (const { modelo, tabela, colunas } of modelosPrisma()) {
    const colunasSql = tabelas.get(tabela);
    if (!colunasSql) {
      faltando.push(`${modelo}: a tabela "${tabela}" não existe no SQL do ERP`);
      continue;
    }
    for (const coluna of colunas) {
      if (!colunasSql.has(coluna)) faltando.push(`${modelo} → ${tabela}.${coluna}`);
    }
  }
  assert.deepEqual(
    faltando,
    [],
    `colunas que o Prisma declara e o ERP não cria: ${faltando.join('; ')}. ` +
      'O schema.prisma precisa ser espelho do que db/schema.sql + db/migrations criam.',
  );
});
