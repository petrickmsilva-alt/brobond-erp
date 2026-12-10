-- 0142 — integridade tenant nas relações operacionais de compras, vendas e financeiro.
-- As FKs simples verificam existência, não pertencimento ao mesmo tenant.
-- Nenhum dado é reatribuído: incompatibilidades bloqueiam a migration.
DO $tenant_preflight$
DECLARE incompatibilidades BIGINT;
BEGIN
  SELECT
    (SELECT count(*) FROM compras c JOIN fornecedores f ON f.id=c.fornecedor_id WHERE c.fornecedor_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM f.empresa_id) +
    (SELECT count(*) FROM compras c JOIN contas_financeiras f ON f.id=c.fin_conta_id WHERE c.fin_conta_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM f.empresa_id) +
    (SELECT count(*) FROM devolucoes d JOIN clientes c ON c.id=d.cliente_id WHERE d.cliente_id IS NOT NULL AND d.empresa_id IS DISTINCT FROM c.empresa_id) +
    (SELECT count(*) FROM devolucoes d JOIN documentos_fiscais f ON f.id=d.documento_fiscal_id WHERE d.documento_fiscal_id IS NOT NULL AND d.empresa_id IS DISTINCT FROM f.empresa_id) +
    (SELECT count(*) FROM envios e JOIN vendas v ON v.id=e.venda_id WHERE e.empresa_id IS DISTINCT FROM v.empresa_id) +
    (SELECT count(*) FROM documentos_fiscais d JOIN vendas v ON v.id=d.venda_id WHERE d.venda_id IS NOT NULL AND d.empresa_id IS DISTINCT FROM v.empresa_id) +
    (SELECT count(*) FROM gateway_cobrancas g JOIN vendas v ON v.id=g.venda_id WHERE g.venda_id IS NOT NULL AND g.empresa_id IS DISTINCT FROM v.empresa_id) +
    (SELECT count(*) FROM gateway_cobrancas g JOIN contas_financeiras c ON c.id=g.conta_id WHERE g.conta_id IS NOT NULL AND g.empresa_id IS DISTINCT FROM c.empresa_id) +
    (SELECT count(*) FROM gateway_cobrancas g JOIN lancamentos_financeiros l ON l.id=g.lancamento_id WHERE g.lancamento_id IS NOT NULL AND g.empresa_id IS DISTINCT FROM l.empresa_id)
  INTO incompatibilidades;
  IF incompatibilidades > 0 THEN
    RAISE EXCEPTION 'Migration 0142 bloqueada: % relações operacionais/financeiras cross-tenant. Corrija com evidência antes de reaplicar.', incompatibilidades;
  END IF;
END
$tenant_preflight$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_frente_c_fornecedores_empresa_id ON fornecedores (empresa_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_frente_c_contas_financeiras_empresa_id ON contas_financeiras (empresa_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_frente_c_documentos_fiscais_empresa_id ON documentos_fiscais (empresa_id, id);
DO $tenant_fks$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='compras'::regclass AND conname='fk_0142_compras_empresa_fornecedor') THEN
    ALTER TABLE compras ADD CONSTRAINT fk_0142_compras_empresa_fornecedor FOREIGN KEY (empresa_id, fornecedor_id) REFERENCES fornecedores (empresa_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='compras'::regclass AND conname='fk_0142_compras_empresa_conta') THEN
    ALTER TABLE compras ADD CONSTRAINT fk_0142_compras_empresa_conta FOREIGN KEY (empresa_id, fin_conta_id) REFERENCES contas_financeiras (empresa_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='devolucoes'::regclass AND conname='fk_0142_devolucoes_empresa_cliente') THEN
    ALTER TABLE devolucoes ADD CONSTRAINT fk_0142_devolucoes_empresa_cliente FOREIGN KEY (empresa_id, cliente_id) REFERENCES clientes (empresa_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='devolucoes'::regclass AND conname='fk_0142_devolucoes_empresa_documento') THEN
    ALTER TABLE devolucoes ADD CONSTRAINT fk_0142_devolucoes_empresa_documento FOREIGN KEY (empresa_id, documento_fiscal_id) REFERENCES documentos_fiscais (empresa_id, id) ON DELETE SET NULL (documento_fiscal_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='envios'::regclass AND conname='fk_0142_envios_empresa_venda') THEN
    ALTER TABLE envios ADD CONSTRAINT fk_0142_envios_empresa_venda FOREIGN KEY (empresa_id, venda_id) REFERENCES vendas (empresa_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='documentos_fiscais'::regclass AND conname='fk_0142_documentos_fiscais_empresa_venda') THEN
    ALTER TABLE documentos_fiscais ADD CONSTRAINT fk_0142_documentos_fiscais_empresa_venda FOREIGN KEY (empresa_id, venda_id) REFERENCES vendas (empresa_id, id) ON DELETE SET NULL (venda_id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='gateway_cobrancas'::regclass AND conname='fk_0142_gateway_empresa_venda') THEN
    ALTER TABLE gateway_cobrancas ADD CONSTRAINT fk_0142_gateway_empresa_venda FOREIGN KEY (empresa_id, venda_id) REFERENCES vendas (empresa_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='gateway_cobrancas'::regclass AND conname='fk_0142_gateway_empresa_conta') THEN
    ALTER TABLE gateway_cobrancas ADD CONSTRAINT fk_0142_gateway_empresa_conta FOREIGN KEY (empresa_id, conta_id) REFERENCES contas_financeiras (empresa_id, id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='gateway_cobrancas'::regclass AND conname='fk_0142_gateway_empresa_lancamento') THEN
    ALTER TABLE gateway_cobrancas ADD CONSTRAINT fk_0142_gateway_empresa_lancamento FOREIGN KEY (empresa_id, lancamento_id) REFERENCES lancamentos_financeiros (empresa_id, id) NOT VALID;
  END IF;
END
$tenant_fks$;
ALTER TABLE compras VALIDATE CONSTRAINT fk_0142_compras_empresa_fornecedor;
ALTER TABLE compras VALIDATE CONSTRAINT fk_0142_compras_empresa_conta;
ALTER TABLE devolucoes VALIDATE CONSTRAINT fk_0142_devolucoes_empresa_cliente;
ALTER TABLE devolucoes VALIDATE CONSTRAINT fk_0142_devolucoes_empresa_documento;
ALTER TABLE envios VALIDATE CONSTRAINT fk_0142_envios_empresa_venda;
ALTER TABLE documentos_fiscais VALIDATE CONSTRAINT fk_0142_documentos_fiscais_empresa_venda;
ALTER TABLE gateway_cobrancas VALIDATE CONSTRAINT fk_0142_gateway_empresa_venda;
ALTER TABLE gateway_cobrancas VALIDATE CONSTRAINT fk_0142_gateway_empresa_conta;
ALTER TABLE gateway_cobrancas VALIDATE CONSTRAINT fk_0142_gateway_empresa_lancamento;
