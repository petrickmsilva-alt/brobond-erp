-- Wave 3 — fundação WMS dirigido: ondas e tarefas operacionais.
-- Não cria estoque paralelo: tarefas apenas orquestram movimentações canônicas.

CREATE TABLE IF NOT EXISTS wms_ondas (
  id UUID PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  tipo TEXT NOT NULL,
  nome TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planejada',
  idempotency_key TEXT NOT NULL,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  liberado_em TIMESTAMPTZ,
  concluido_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT wms_ondas_tipo_ck CHECK (tipo IN ('picking','putaway')),
  CONSTRAINT wms_ondas_status_ck CHECK (status IN ('planejada','liberada','em_execucao','concluida','cancelada'))
);
CREATE UNIQUE INDEX IF NOT EXISTS wms_ondas_empresa_idempotencia_uq
  ON wms_ondas (empresa_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS wms_ondas_empresa_id_uq
  ON wms_ondas (empresa_id, id);
CREATE INDEX IF NOT EXISTS wms_ondas_empresa_status_idx
  ON wms_ondas (empresa_id, status, criado_em DESC);

CREATE TABLE IF NOT EXISTS wms_tarefas (
  id UUID PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  onda_id UUID NOT NULL,
  tipo TEXT NOT NULL,
  venda_id INTEGER REFERENCES vendas(id) ON DELETE SET NULL,
  envio_id INTEGER REFERENCES envios(id) ON DELETE SET NULL,
  produto_id INTEGER NOT NULL REFERENCES produtos(id),
  tamanho_id INTEGER REFERENCES tamanhos(id),
  origem_local_id INTEGER REFERENCES locais(id),
  destino_local_id INTEGER REFERENCES locais(id),
  quantidade INTEGER NOT NULL,
  quantidade_processada INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pendente',
  atribuido_por INTEGER REFERENCES usuarios(id),
  idempotency_key TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  iniciado_em TIMESTAMPTZ,
  concluido_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT wms_tarefas_onda_empresa_fk FOREIGN KEY (empresa_id, onda_id) REFERENCES wms_ondas(empresa_id, id) ON DELETE CASCADE,
  CONSTRAINT wms_tarefas_tipo_ck CHECK (tipo IN ('picking','putaway')),
  CONSTRAINT wms_tarefas_status_ck CHECK (status IN ('pendente','atribuida','em_execucao','concluida','cancelada')),
  CONSTRAINT wms_tarefas_quantidade_ck CHECK (quantidade > 0 AND quantidade_processada >= 0 AND quantidade_processada <= quantidade),
  CONSTRAINT wms_tarefas_origem_destino_ck CHECK (
    (tipo = 'picking' AND origem_local_id IS NOT NULL) OR
    (tipo = 'putaway' AND destino_local_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS wms_tarefas_empresa_idempotencia_uq
  ON wms_tarefas (empresa_id, idempotency_key);
CREATE INDEX IF NOT EXISTS wms_tarefas_claim_idx
  ON wms_tarefas (empresa_id, tipo, status, criado_em, id);
CREATE INDEX IF NOT EXISTS wms_tarefas_onda_idx
  ON wms_tarefas (empresa_id, onda_id, status);
