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

-- Migration forward-only: NÃO executar rollback estrutural automático.
-- A aplicação pode já ter preservado entregas com webhook_id NULL e proveniência.
-- Não remover colunas, não restaurar ON DELETE CASCADE e não apagar o registro
-- de schema_migrations. Em falha de deploy, manter o schema e corrigir/rolar
-- adiante a aplicação compatível. Recuperação de desastre exige backup integral,
-- endpoints de webhook desativados e decisão explícita sobre cada linha órfã.
