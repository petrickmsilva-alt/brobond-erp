-- Wave 2 — lotes retomáveis da importação universal.
-- Cada lote é um checkpoint de linhas e possui exatamente um async_job associado.
CREATE TABLE IF NOT EXISTS importacao_universal_lotes (
  id UUID PRIMARY KEY,
  sessao_id UUID NOT NULL REFERENCES importacao_universal_sessoes(id) ON DELETE CASCADE,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE RESTRICT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  async_job_id UUID NOT NULL REFERENCES async_jobs(id) ON DELETE RESTRICT,
  numero_lote INTEGER NOT NULL,
  referencias JSONB NOT NULL,
  total_linhas INTEGER NOT NULL,
  estado TEXT NOT NULL DEFAULT 'queued',
  resultado JSONB,
  erro TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  iniciado_em TIMESTAMPTZ,
  finalizado_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT importacao_universal_lotes_numero_ck CHECK (numero_lote >= 0),
  CONSTRAINT importacao_universal_lotes_total_ck CHECK (total_linhas >= 1),
  CONSTRAINT importacao_universal_lotes_referencias_array_ck CHECK (jsonb_typeof(referencias) = 'array'),
  CONSTRAINT importacao_universal_lotes_estado_ck CHECK (estado IN ('queued','running','succeeded','failed','dead_letter','cancelled')),
  CONSTRAINT importacao_universal_lotes_sessao_numero_uq UNIQUE (sessao_id, numero_lote),
  CONSTRAINT importacao_universal_lotes_job_uq UNIQUE (async_job_id)
);
CREATE INDEX IF NOT EXISTS importacao_universal_lotes_sessao_estado_idx
  ON importacao_universal_lotes (sessao_id, estado, numero_lote);
CREATE INDEX IF NOT EXISTS importacao_universal_lotes_empresa_criado_idx
  ON importacao_universal_lotes (empresa_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS importacao_universal_lotes_failed_idx
  ON importacao_universal_lotes (empresa_id, finalizado_em DESC)
  WHERE estado IN ('failed','dead_letter');
