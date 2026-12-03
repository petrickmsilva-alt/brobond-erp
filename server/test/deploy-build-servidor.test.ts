// ============================================================================
// DEPLOY — a API é COMPILADA antes de iniciar (Render, CI e VPS).
// ----------------------------------------------------------------------------
// O startCommand de produção é `npm --workspace server start`, que é
// `node dist/index.js`. `npm run build` compila SÓ o front (Vite); o bundle da
// API vem de `npm run build:server`. Sem ele, `server/dist` não existe e o
// processo morre no boot com MODULE_NOT_FOUND — falha que não aparece em
// nenhum teste, porque a suíte roda a API via `tsx` direto do fonte.
//
// Este teste é a trava: se alguém remover `build:server` de qualquer um dos
// três descritores de deploy, a suíte reprova e obriga uma decisão explícita.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const ler = (arquivo: string) => readFileSync(RAIZ + arquivo, 'utf8');

/** Lê o valor de uma chave escalar do render.yaml (primeira ocorrência). */
function valorYaml(chave: string): string {
  const m = new RegExp(`^\\s*${chave}:\\s*(.+)$`, 'm').exec(ler('render.yaml'));
  assert.ok(m, `render.yaml precisa declarar ${chave}`);
  return m[1].trim();
}

test('o start de produção executa o bundle compilado (server/dist/index.js)', () => {
  const pkg = JSON.parse(ler('server/package.json')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts.start, 'node dist/index.js', 'o start não pode depender de tsx nem do fonte');
  assert.ok(pkg.scripts.build, 'server precisa ter script de build');
  // O script de build é o único lugar que define o caminho do artefato.
  assert.match(ler('scripts/build-server.mjs'), /outfile:\s*'dist\/index\.js'/, 'o bundle precisa sair em dist/index.js');
});

test('render.yaml: buildCommand compila a API ANTES do prune', () => {
  const build = valorYaml('buildCommand');
  assert.match(build, /npm run build:server/, 'sem build:server o startCommand falha com MODULE_NOT_FOUND');
  // O esbuild é devDependency: o prune remove o compilador, então o build tem
  // de vir antes.
  assert.ok(build.indexOf('npm run build:server') < build.indexOf('npm prune'), 'build:server precisa rodar antes de npm prune');
  assert.equal(valorYaml('startCommand'), 'npm --workspace server start');
});

test('CI: a API é compilada e o artefato é conferido', () => {
  const ci = ler('.github/workflows/ci.yml');
  assert.match(ci, /run:\s*npm run build:server/, 'o CI precisa compilar a API');
  assert.match(ci, /test -s server\/dist\/index\.js/, 'o CI precisa conferir que o artefato do start existe');
});

test('Dockerfile (VPS): o estágio de build gera o bundle da API', () => {
  const dockerfile = ler('deploy/vps/Dockerfile');
  const inicioBuild = dockerfile.search(/^FROM\s+\S+\s+AS\s+build\s*$/m);
  const inicioRuntime = dockerfile.search(/^FROM\s+\S+\s+AS\s+runtime\s*$/m);
  assert.ok(inicioBuild >= 0 && inicioRuntime > inicioBuild, 'o Dockerfile precisa ter os estágios build e runtime');
  // Procura o COMANDO (linha RUN), não a menção em comentário.
  const run = /^RUN\s+.*npm run build:server.*$/m.exec(dockerfile);
  assert.ok(run, 'o Dockerfile precisa executar npm run build:server');
  assert.ok(run.index > inicioBuild && run.index < inicioRuntime, 'npm run build:server precisa rodar no estágio de build, antes do runtime');
});
