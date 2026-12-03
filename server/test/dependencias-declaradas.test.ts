// ============================================================================
// DEPENDÊNCIAS — todo import precisa estar declarado no package.json dono, e
// só a raiz tem package-lock.json.
// ----------------------------------------------------------------------------
// O repositório é um monorepo npm workspaces: a raiz é dona de `modules/` e
// `scripts/`, e cada workspace é dono do seu `src/`. Um import "fantasma"
// (pacote usado mas não declarado) só funciona por acaso — porque outro
// pacote o trouxe para o node_modules — e quebra no primeiro `npm ci` limpo,
// no prune de produção ou numa atualização de versão.
//
// Este teste é a trava:
//   • todo specifier de pacote (import/export/require/import dinâmico) em
//     código do repositório está declarado no manifesto do seu dono
//     (dependencies, devDependencies, peerDependencies ou optionalDependencies);
//   • nenhum workspace tem package-lock.json próprio — a raiz é a única
//     fonte de verdade (um lock por workspace instala versões diferentes das
//     do CI e do deploy).
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const ler = (relativo: string) => readFileSync(path.join(RAIZ, relativo), 'utf8');
const IGNORAR_DIRS = ['node_modules', 'dist', 'build', 'backups', '.git', 'coverage'];
const CODIGO = /\.(ts|tsx|mjs|cjs|js|jsx)$/;
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

function arquivos(dir: string, acc: string[] = []): string[] {
  const absoluto = path.join(RAIZ, dir);
  if (!existsSync(absoluto)) return acc;
  for (const nome of readdirSync(absoluto)) {
    if (IGNORAR_DIRS.includes(nome)) continue;
    const relativo = path.posix.join(dir, nome);
    if (statSync(path.join(RAIZ, relativo)).isDirectory()) arquivos(relativo, acc);
    else if (CODIGO.test(nome)) acc.push(relativo);
  }
  return acc;
}

/** Remove comentários para que um import comentado não conte como uso. */
const semComentarios = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Nomes de pacote (sem subpath) importados por um arquivo. */
function pacotesImportados(src: string): Set<string> {
  const re = /(?:^|[\s;])(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  const nomes = new Set<string>();
  for (const m of semComentarios(src).matchAll(re)) {
    const spec = m[1] || m[2] || m[3];
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('@/') || spec.startsWith('virtual:') || BUILTINS.has(spec)) continue;
    nomes.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
  }
  return nomes;
}

const manifesto = (relativo: string) => JSON.parse(ler(relativo)) as Record<string, Record<string, string> | undefined>;
const declarados = (m: Record<string, Record<string, string> | undefined>) =>
  new Set(Object.keys({ ...m.dependencies, ...m.devDependencies, ...m.peerDependencies, ...m.optionalDependencies }));

const workspaces = readdirSync(path.join(RAIZ, 'packages')).filter((p) => existsSync(path.join(RAIZ, 'packages', p, 'package.json')));
const escopos = [
  { nome: 'raiz (modules/ e scripts/)', manifesto: 'package.json', dirs: ['modules', 'scripts'], soltos: ['eslint.config.mjs'] },
  { nome: 'server', manifesto: 'server/package.json', dirs: ['server/src', 'server/test'], soltos: [] },
  {
    nome: 'client',
    manifesto: 'client/package.json',
    dirs: ['client/src'],
    soltos: ['client/vite.config.ts', 'client/vitest.config.ts', 'client/postcss.config.js', 'client/tailwind.config.js'],
  },
  ...workspaces.map((p) => ({ nome: `packages/${p}`, manifesto: `packages/${p}/package.json`, dirs: [`packages/${p}/src`], soltos: [] })),
];

test('todo pacote importado está declarado no package.json do seu dono', () => {
  const faltando: string[] = [];
  for (const escopo of escopos) {
    const declaradosNoEscopo = declarados(manifesto(escopo.manifesto));
    const lista = [...escopo.dirs.flatMap((d) => arquivos(d)), ...escopo.soltos.filter((f) => existsSync(path.join(RAIZ, f)))];
    for (const arquivo of lista) {
      for (const pacote of pacotesImportados(ler(arquivo))) {
        if (declaradosNoEscopo.has(pacote) || workspaces.some((w) => `@brobond/${w}` === pacote)) continue;
        faltando.push(`${escopo.nome}: ${pacote} (${arquivo})`);
      }
    }
  }
  assert.deepEqual(
    faltando,
    [],
    `import sem dependência declarada: ${faltando.join(' | ')}. ` +
      'Declare no package.json dono (raiz para modules/ e scripts/) — ou, se for ferramenta opcional, em peerDependencies com peerDependenciesMeta.optional.',
  );
});

test('nenhum workspace tem package-lock.json próprio (a raiz é a única fonte de verdade)', () => {
  const locks = [...workspaces.map((p) => `packages/${p}/package-lock.json`), 'server/package-lock.json', 'client/package-lock.json'].filter((f) =>
    existsSync(path.join(RAIZ, f)),
  );
  assert.deepEqual(
    locks,
    [],
    `lock duplicado: ${locks.join(', ')}. Com npm workspaces só o package-lock.json da raiz é usado; ` +
      'um lock por workspace instala versões diferentes das do CI e do deploy.',
  );
});
