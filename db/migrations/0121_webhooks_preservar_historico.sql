-- ============================================================================
-- 0121 — preservação do histórico legado de webhooks.
--
-- Entregas antigas sem empresa_id podem conter dados de titularidade desconhecida.
-- Ao excluir um webhook reassociado, elas devem ser preservadas e desvinculadas,
-- nunca atribuídas à empresa atual nem apagadas por ON DELETE CASCADE.
-- ============================================================================
ALTER TABLE webhook_entregas
  ADD COLUMN IF NOT EXISTS webhook_origem_id INTEGER NULL;

ALTER TABLE webhook_entregas
  ADD COLUMN IF NOT EXISTS webhook_origem_nome TEXT NULL;

ALTER TABLE webhook_entregas
  ALTER COLUMN webhook_id DROP NOT NULL;

ALTER TABLE webhook_entregas
  DROP CONSTRAINT IF EXISTS webhook_entregas_webhook_id_fkey;

ALTER TABLE webhook_entregas
  ADD CONSTRAINT webhook_entregas_webhook_id_fkey
  FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE webhook_entregas
  VALIDATE CONSTRAINT webhook_entregas_webhook_id_fkey;

CREATE INDEX IF NOT EXISTS idx_webhook_entregas_origem
  ON webhook_entregas (webhook_origem_id, id DESC)
  WHERE webhook_id IS NULL AND webhook_origem_id IS NOT NULL;

-- Rollback manual (somente depois de confirmar que não existem entregas
-- desvinculadas: SELECT count(*) FROM webhook_entregas WHERE webhook_id IS NULL):
--   DROP INDEX IF EXISTS idx_webhook_entregas_origem;
--   ALTER TABLE webhook_entregas DROP CONSTRAINT IF EXISTS webhook_entregas_webhook_id_fkey;
--   -- Recriar ON DELETE CASCADE e NOT NULL só é possível após reatribuir ou
--   -- arquivar externamente todas as linhas com webhook_id NULL.
--   ALTER TABLE webhook_entregas ALTER COLUMN webhook_id SET NOT NULL;
--   ALTER TABLE webhook_entregas ADD CONSTRAINT webhook_entregas_webhook_id_fkey
--     FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE;
--   ALTER TABLE webhook_entregas DROP COLUMN IF EXISTS webhook_origem_nome;
--   ALTER TABLE webhook_entregas DROP COLUMN IF EXISTS webhook_origem_id;
