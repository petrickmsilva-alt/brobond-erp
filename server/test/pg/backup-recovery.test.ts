import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { montarBackupSql } from '../../src/backup';

test('PG backup: FK closure, nullable cycles, self references, text zeros, revoked tokens and sequences', {
  skip: !process.env.DATABASE_URL ? 'requer PostgreSQL real' : false,
}, async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const schema = `backup_regression_${process.pid}`;
  const sensitive = randomBytes(32).toString('hex');
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE parents (id serial PRIMARY KEY, nome text);
      CREATE TABLE orders (id serial PRIMARY KEY, parent_id int NOT NULL REFERENCES parents(id), document_id int, sku text,
                           token_hash text NOT NULL UNIQUE, token text NOT NULL, credenciais_cifradas text, senha_hash text);
      CREATE TABLE documents (id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id));
      ALTER TABLE orders ADD FOREIGN KEY(document_id) REFERENCES documents(id);
      CREATE TABLE nodes (id serial PRIMARY KEY, parent_id int REFERENCES nodes(id));
      CREATE TABLE empty_rows (id serial PRIMARY KEY);
      CREATE TABLE fin_periodos_contabeis (id serial PRIMARY KEY, estado text);
      CREATE TABLE fin_periodos_travas_empresa (empresa_id int PRIMARY KEY REFERENCES parents(id), versao bigint NOT NULL);
      CREATE TABLE usuarios (id serial PRIMARY KEY, nome text NOT NULL, senha_hash text, mfa_secret text, mfa_backup_hashes text, mfa_ativado_em timestamptz, mfa_ultimo_passo bigint, reset_token_hash text, reset_expira_em timestamptz, convite_token_hash text, convite_expira_em timestamptz);
      CREATE TABLE binary_files (id serial PRIMARY KEY, payload bytea NOT NULL);
      CREATE TABLE configuracoes (id serial PRIMARY KEY, chave text NOT NULL, valor text NOT NULL);
      CREATE TABLE connectors (id text PRIMARY KEY, status text NOT NULL, access_token text, refresh_token text, client_secret text);
      CREATE TABLE gateway_configs (id serial PRIMARY KEY, ativo boolean NOT NULL, credenciais_cifradas text);
      CREATE TABLE webhooks (id serial PRIMARY KEY, ativo boolean NOT NULL, segredo_cifrado text);
      CREATE TABLE empresa_fiscal_config (id serial PRIMARY KEY, habilitado boolean NOT NULL, provider_token_cifrado text);
      CREATE TABLE oauth_clients (id serial PRIMARY KEY, ativo boolean NOT NULL, secret_hash text);
      CREATE TABLE print_agents (id serial PRIMARY KEY, token_hash text NOT NULL, revoked_at timestamptz);
      CREATE TABLE print_pairing_codes (id serial PRIMARY KEY, code_hash text NOT NULL, used_at timestamptz, expires_at timestamptz NOT NULL);
      CREATE TABLE cron_job_locks (id serial PRIMARY KEY, state text NOT NULL, released_at timestamptz, expires_at timestamptz NOT NULL, heartbeat_at timestamptz NOT NULL);
      CREATE TABLE cron_work_items (id serial PRIMARY KEY, lock_id int NOT NULL REFERENCES cron_job_locks(id), state text NOT NULL, fencing_token bigint NOT NULL);
      CREATE FUNCTION guard_period() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF EXISTS(SELECT 1 FROM fin_periodos_contabeis WHERE estado='fechado') THEN
          RAISE EXCEPTION 'Período fechado';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER protect_period BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_period();
      CREATE FUNCTION travar_empresa() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        INSERT INTO fin_periodos_travas_empresa(empresa_id,versao) VALUES(NEW.parent_id,1)
        ON CONFLICT (empresa_id) DO UPDATE SET versao=fin_periodos_travas_empresa.versao+1;
        RETURN NEW;
      END $$;
      CREATE TRIGGER lock_order_company AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION travar_empresa();
      INSERT INTO parents VALUES (9, 'Empresa A');
      INSERT INTO orders(id,parent_id,sku,token_hash,token,credenciais_cifradas,senha_hash) VALUES (17,9,'000123',$1,$1,$1,$1);
      INSERT INTO usuarios(nome,senha_hash,mfa_secret,mfa_backup_hashes,mfa_ativado_em,mfa_ultimo_passo,reset_token_hash,reset_expira_em,convite_token_hash,convite_expira_em)
        VALUES ('Operador A',$1,$1,$1,now(),123,$1,now() + interval '1 hour',$1,now() + interval '1 hour');
      INSERT INTO configuracoes(chave,valor) VALUES ('app.secret','must-not-survive-restore');
      INSERT INTO connectors VALUES ('shop-1','CONNECTED',$1,$1,$1);
      INSERT INTO gateway_configs(ativo,credenciais_cifradas) VALUES (true,$1);
      INSERT INTO webhooks(ativo,segredo_cifrado) VALUES (true,$1);
      INSERT INTO empresa_fiscal_config(habilitado,provider_token_cifrado) VALUES (true,$1);
      INSERT INTO oauth_clients(ativo,secret_hash) VALUES (true,$1);
      INSERT INTO print_agents(token_hash) VALUES ($1);
      INSERT INTO print_pairing_codes(code_hash,expires_at) VALUES ($1,now() + interval '1 hour');
      INSERT INTO cron_job_locks(state,expires_at,heartbeat_at) VALUES ('HELD',now() + interval '1 hour',now());
      INSERT INTO cron_work_items(lock_id,state,fencing_token) VALUES (1,'PROCESSING',1);
    `.replace(/\$1/g, "'" + sensitive + "'"));
    const arquivoBinario = Buffer.from([0, 255, 37, 80, 68, 70, 0, 39]);
    await client.query('INSERT INTO binary_files(payload) VALUES ($1)', [arquivoBinario]);
    await client.query('INSERT INTO documents VALUES (20,17); UPDATE orders SET document_id=20 WHERE id=17');
    // O filho existe fisicamente antes do pai referenciado. O backup não
    // pode depender da ordem acidental do heap para satisfazer uma auto-FK.
    await client.query('INSERT INTO nodes VALUES (1,NULL); INSERT INTO nodes VALUES (2,NULL); UPDATE nodes SET parent_id=2 WHERE id=1');
    await client.query("INSERT INTO fin_periodos_contabeis VALUES (1,'fechado')");
    await client.query('UPDATE fin_periodos_travas_empresa SET versao=7 WHERE empresa_id=9');
    const sql = await montarBackupSql(client, [
      'documents', 'orders', 'nodes', 'empty_rows', 'fin_periodos_contabeis', 'fin_periodos_travas_empresa', 'usuarios',
      'binary_files', 'configuracoes', 'connectors', 'gateway_configs', 'webhooks',
      'empresa_fiscal_config', 'oauth_clients', 'print_agents', 'print_pairing_codes',
      'cron_job_locks', 'cron_work_items',
    ], 'regression\nSELECT forbidden;');
    assert.equal(sql.includes('\nSELECT forbidden;'), false, 'actor must not inject executable SQL through a comment');
    assert.equal(sql.includes(sensitive), false, 'backup exported authentication material');
    assert.match(sql, /ON CONFLICT \("empresa_id"\) DO UPDATE SET "versao" = GREATEST\("fin_periodos_travas_empresa"\."versao", EXCLUDED\."versao"\)/);
    assert.ok(sql.includes('INSERT INTO "parents"'), 'FK parent missing from resource inventory must be included');
    await client.query('INSERT INTO empty_rows VALUES (99)');
    await client.query(sql);
    await client.query(sql);
    assert.equal((await client.query('SELECT count(*)::int n FROM empty_rows')).rows[0].n, 0, 'empty source table must clear stale target rows');
    const order = (await client.query('SELECT * FROM orders WHERE id=17')).rows[0];
    assert.equal(order.sku, '000123');
    assert.equal((await client.query('SELECT estado FROM fin_periodos_contabeis WHERE id=1')).rows[0].estado, 'fechado');
    assert.ok(Number((await client.query('SELECT versao FROM fin_periodos_travas_empresa WHERE empresa_id=9')).rows[0].versao) >= 7, 'restore não pode regredir o fencing token de fechamento financeiro');
    assert.equal(order.document_id, 20);
    assert.equal(order.parent_id, 9);
    assert.equal(order.credenciais_cifradas, null);
    assert.equal(order.senha_hash, null);
    assert.ok(order.token_hash.startsWith('REVOKED_BY_RESTORE:'));
    assert.ok(order.token.startsWith('REVOKED_BY_RESTORE:'));
    assert.equal(/^[a-f0-9]+$/i.test(order.token), false, 'revoked raw token must not satisfy public route token format');
    assert.equal((await client.query('SELECT parent_id FROM nodes WHERE id=1')).rows[0].parent_id, 2, 'auto-FK deve ser restaurada na segunda fase mesmo com pai inserido depois');
    const next = (await client.query("INSERT INTO parents(nome) VALUES ('Empresa B') RETURNING id")).rows[0].id;
    assert.equal(next, 10, 'sequence must advance past restored identifiers');
    assert.equal((await client.query('SELECT count(*)::int n FROM documents')).rows[0].n, 1);
    const usuarioRestaurado = (await client.query('SELECT mfa_secret, mfa_backup_hashes, mfa_ativado_em, mfa_ultimo_passo, reset_token_hash, convite_token_hash FROM usuarios WHERE id=1')).rows[0];
    assert.equal(usuarioRestaurado.mfa_secret, null);
    assert.equal(usuarioRestaurado.mfa_backup_hashes, null);
    assert.equal(usuarioRestaurado.mfa_ativado_em, null, 'MFA precisa ser reconfigurado após restore');
    assert.equal(usuarioRestaurado.mfa_ultimo_passo, null);
    assert.equal(usuarioRestaurado.reset_token_hash, null);
    assert.equal(usuarioRestaurado.convite_token_hash, null);
    assert.deepEqual((await client.query('SELECT payload FROM binary_files WHERE id=1')).rows[0].payload, arquivoBinario, 'bytea deve preservar bytes exatos via decode(hex)');
    assert.equal((await client.query("SELECT count(*)::int n FROM configuracoes WHERE chave='app.secret'")).rows[0].n, 0, 'configuração livre potencialmente secreta deve ser limpa');
    assert.equal((await client.query('SELECT status FROM connectors WHERE id=$1', ['shop-1'])).rows[0].status, 'DISCONNECTED');
    assert.equal((await client.query('SELECT ativo, credenciais_cifradas FROM gateway_configs WHERE id=1')).rows[0].ativo, false);
    assert.equal((await client.query('SELECT credenciais_cifradas FROM gateway_configs WHERE id=1')).rows[0].credenciais_cifradas, null);
    assert.equal((await client.query('SELECT ativo, segredo_cifrado FROM webhooks WHERE id=1')).rows[0].ativo, false);
    assert.equal((await client.query('SELECT segredo_cifrado FROM webhooks WHERE id=1')).rows[0].segredo_cifrado, null);
    assert.equal((await client.query('SELECT habilitado, provider_token_cifrado FROM empresa_fiscal_config WHERE id=1')).rows[0].habilitado, false);
    assert.equal((await client.query('SELECT ativo, secret_hash FROM oauth_clients WHERE id=1')).rows[0].ativo, false);
    assert.equal((await client.query('SELECT token_hash, revoked_at FROM print_agents WHERE id=1')).rows[0].token_hash.startsWith('REVOKED_BY_RESTORE:'), true);
    assert.ok((await client.query('SELECT revoked_at FROM print_agents WHERE id=1')).rows[0].revoked_at);
    const pairing = (await client.query('SELECT code_hash, used_at, expires_at FROM print_pairing_codes WHERE id=1')).rows[0];
    assert.ok(pairing.code_hash.startsWith('REVOKED_BY_RESTORE:'));
    assert.ok(pairing.used_at);
    assert.ok(new Date(pairing.expires_at).getTime() <= Date.now());
    const lock = (await client.query('SELECT state, released_at, expires_at FROM cron_job_locks WHERE id=1')).rows[0];
    assert.equal(lock.state, 'RELEASED');
    assert.ok(lock.released_at);
    assert.ok(new Date(lock.expires_at).getTime() <= Date.now());
    assert.equal((await client.query('SELECT count(*)::int n FROM cron_work_items WHERE lock_id=1')).rows[0].n, 1);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
