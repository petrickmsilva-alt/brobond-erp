import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, new URL('../', import.meta.url)), 'utf8');

test('blueprint Render compila a API antes do prune e inicia o bundle gerado', () => {
  const render = read('render.yaml');
  const rootPackage = JSON.parse(read('package.json'));
  const serverPackage = JSON.parse(read('server/package.json'));
  const workflow = read('.github/workflows/ci.yml');

  assert.match(render, /^\s*buildCommand:.*npm run build:server.*npm prune --omit=dev\s*$/m);
  assert.match(render, /^\s*startCommand:\s*npm --workspace server start\s*$/m);
  assert.equal(typeof rootPackage.scripts?.['build:server'], 'string');
  assert.match(serverPackage.scripts?.start || '', /node dist\/index\.js/);
  assert.match(workflow, /npm run build:server && test -s server\/dist\/index\.js/);
});
