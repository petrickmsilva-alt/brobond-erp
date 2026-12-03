// ============================================================================
// COMMERCE — invariantes de código-fonte preservadas do gate da loja nativa.
// ----------------------------------------------------------------------------
// O `scripts/commerce-enterprise-audit.ts` foi removido junto com a vitrine
// nativa (ADR-0007): ele auditava /loja, carrinho, SEO e checkout público, e
// quebrava com ENOENT porque os módulos que lia não existem mais.
//
// Estas duas checagens NÃO dependiam da vitrine e não têm equivalente em
// outro gate, então foram preservadas aqui:
//   • nenhum `organizationId`/`organization_id` em código ou migração — a
//     tenancy do ERP é `empresa_id` (server/src/empresa.ts);
//   • nenhum segredo no front nem log de servidor que exponha credencial.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const ler = (relativo: string) => readFileSync(path.join(RAIZ, relativo), 'utf8');

const IGNORAR_DIRS = ['node_modules', 'dist', 'build', 'backups', '.git', 'coverage'];

function arquivos(dir: string, filtro: (f: string) => boolean, acc: string[] = []): string[] {
  const absoluto = path.join(RAIZ, dir);
  if (!existsSync(absoluto)) return acc;
  for (const nome of readdirSync(absoluto)) {
    if (IGNORAR_DIRS.includes(nome)) continue;
    const relativo = path.posix.join(dir, nome);
    if (statSync(path.join(RAIZ, relativo)).isDirectory()) arquivos(relativo, filtro, acc);
    else if (filtro(relativo)) acc.push(relativo);
  }
  return acc;
}

/** Remove comentários para que uma menção em comentário não gere falso positivo. */
const semComentarios = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const semTestes = (f: string) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f);

test('nenhum organizationId/organization_id em código ou migração (empresa = tenant)', () => {
  const dirs = ['client/src', 'server/src', 'modules', 'scripts', 'db/migrations'];
  const achados = dirs
    .flatMap((d) => arquivos(d, (f) => /\.(ts|tsx|sql|mjs)$/.test(f)))
    .filter((f) => /organizationId|organization_id/.test(f.endsWith('.sql') ? ler(f) : semComentarios(ler(f))));
  assert.deepEqual(
    achados,
    [],
    `tenancy fora do padrão: ${achados.join(', ')}. A fronteira de dados do ERP é empresa_id.`,
  );
});

test('nenhum segredo no front nem log de servidor que exponha credencial', () => {
  const front = arquivos('client/src', (f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
  const padroes = /(APP_USR-[0-9a-f-]{8,}|sk_live_[A-Za-z0-9]+|MP_ACCESS_TOKEN|MERCADOPAGO_ACCESS_TOKEN|access_token\s*[:=]\s*['"][A-Za-z0-9_-]{16,})/;
  const segredos = front.filter((f) => padroes.test(ler(f)));
  assert.deepEqual(segredos, [], `segredo no código do front: ${segredos.join(', ')}`);

  const back = [...arquivos('server/src/commerce', semTestes), ...arquivos('modules/payments', semTestes)];
  const logs = back.flatMap((f) =>
    semComentarios(ler(f))
      .split('\n')
      .filter((l) => /console\.(log|info|warn|error)\(/.test(l) && /(access_token|secret|password|senha|authorization|credentials)\b/i.test(l))
      .map((l) => `${f}: ${l.trim().slice(0, 80)}`),
  );
  assert.deepEqual(logs, [], `log com nome de credencial: ${logs.join(' | ')}`);
});
