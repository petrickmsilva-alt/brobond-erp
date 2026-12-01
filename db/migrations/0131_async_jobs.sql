-- Wave 2 — fila durável genérica de jobs assíncronos.
-- A commerce_outbox continua sendo a fila de eventos de integração; esta tabela
-- coordena trabalhos internos longos, retomáveis e idempotentes.
CREATE TABLE IF NOT EXISTS async_jobs (
  id UUID PRIMARY KEY,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE RESTRICT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
  tipo TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 8,
  prioridade INTEGER NOT NULL DEFAULT 0,
  disponivel_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_owner TEXT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  ultimo_erro TEXT,
  resultado JSONB,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  iniciado_em TIMESTAMPTZ,
  finalizado_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT async_jobs_status_ck CHECK (status IN ('queued','running','succeeded','failed','dead_letter','cancelled')),
  CONSTRAINT async_jobs_payload_obj_ck CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT async_jobs_attempts_ck CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 20),
  CONSTRAINT async_jobs_prioridade_ck CHECK (prioridade BETWEEN -100 AND 100),
  CONSTRAINT async_jobs_lease_ck CHECK (
    (status = 'running' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND heartbeat_at IS NOT NULL)
    OR status <> 'running'
  )
);

-- Índice único por tenant/tipo/chave. O COALESCE cobre jobs de sistema sem tenant.
CREATE UNIQUE INDEX IF NOT EXISTS async_jobs_idempotency_idx
  ON async_jobs (COALESCE(empresa_id, 0), tipo, idempotency_key);
CREATE INDEX IF NOT EXISTS async_jobs_claim_idx
  ON async_jobs (status, disponivel_em, prioridade DESC, criado_em, id);
CREATE INDEX IF NOT EXISTS async_jobs_tenant_idx
  ON async_jobs (empresa_id, status, criado_em DESC);
CREATE INDEX IF NOT EXISTS async_jobs_lease_idx
  ON async_jobs (lease_expires_at, id)
  WHERE status = 'running';
CREATE INDEX IF NOT EXISTS async_jobs_dead_letter_idx
  ON async_jobs (empresa_id, tipo, finalizado_em DESC)
  WHERE status = 'dead_letter';
