import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  outfile: 'dist/index.js',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
});
