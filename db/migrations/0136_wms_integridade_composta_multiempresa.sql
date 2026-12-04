-- ============================================================================
-- 0136 — WMS: integridade composta das referências por empresa.
--
-- A migration 0052 criou transferências, itens, eventos e reservas com
-- empresa_id, mas deixou referências simples por ID. Isso permitia persistir,
-- por SQL direto ou caminho de serviço incompleto, um item/reserva da empresa
-- A apontando para produto da empresa B, ou uma transferência apontando para
-- local de outra empresa. A API agora valida antes de gravar; estas FKs tornam
-- a mesma regra obrigatória no PostgreSQL.
--
-- Sem backfill automático: dados legados inconsistentes geram NOTICE.
-- FKs NOT VALID protegem novas gravações sem bloquear a inicialização por
-- referências históricas; VALIDATE fica condicionado ao saneamento auditado.
-- ============================================================================

DO $wms_preflight$
DECLARE
  referencias_invalidas BIGINT;
BEGIN
  SELECT
    (SELECT count(*)
       FROM estoque_transferencias t
       LEFT JOIN locais o ON o.id = t.origem_local_id
       LEFT JOIN locais d ON d.id = t.destino_local_id
      WHERE o.id IS NULL OR d.id IS NULL
         OR t.empresa_id IS DISTINCT FROM o.empresa_id
         OR t.empresa_id IS DISTINCT FROM d.empresa_id)
    +
    (SELECT count(*)
       FROM estoque_transferencia_itens i
       LEFT JOIN estoque_transferencias t ON t.id = i.transferencia_id
       LEFT JOIN produtos p ON p.id = i.produto_id
      WHERE t.id IS NULL OR p.id IS NULL
         OR i.empresa_id IS DISTINCT FROM t.empresa_id
         OR i.empresa_id IS DISTINCT FROM p.empresa_id)
    +
    (SELECT count(*)
       FROM estoque_transferencia_eventos e
       LEFT JOIN estoque_transferencias t ON t.id = e.transferencia_id
      WHERE t.id IS NULL OR e.empresa_id IS DISTINCT FROM t.empresa_id)
    +
    (SELECT count(*)
       FROM estoque_reservas r
       LEFT JOIN produtos p ON p.id = r.produto_id
       LEFT JOIN locais l ON l.id = r.local_id
      WHERE p.id IS NULL
         OR r.empresa_id IS DISTINCT FROM p.empresa_id
         OR (r.local_id IS NOT NULL AND (l.id IS NULL OR r.empresa_id IS DISTINCT FROM l.empresa_id)))
    INTO referencias_invalidas;

  IF referencias_invalidas > 0 THEN
    RAISE NOTICE
      'WMS 0136: encontradas % referências históricas ausentes ou pertencentes a outra empresa. Nenhuma linha será reatribuída ou apagada; as FKs NOT VALID protegerão novas gravações e a validação histórica ficará pendente de reconciliação explícita.',
      referencias_invalidas;
  END IF;
END
$wms_preflight$;

-- Chave de destino para as FKs compostas dos filhos da transferência.
CREATE UNIQUE INDEX IF NOT EXISTS uq_wms_transferencias_empresa_id
  ON estoque_transferencias (empresa_id, id);

DO $wms_foreign_keys$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('estoque_transferencias', 'fk_wms_transferencias_empresa_origem',
       'FOREIGN KEY (empresa_id, origem_local_id) REFERENCES locais (empresa_id, id)'),
      ('estoque_transferencias', 'fk_wms_transferencias_empresa_destino',
       'FOREIGN KEY (empresa_id, destino_local_id) REFERENCES locais (empresa_id, id)'),
      ('estoque_transferencia_itens', 'fk_wms_transf_itens_empresa_documento',
       'FOREIGN KEY (empresa_id, transferencia_id) REFERENCES estoque_transferencias (empresa_id, id)'),
      ('estoque_transferencia_itens', 'fk_wms_transf_itens_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id)'),
      ('estoque_transferencia_eventos', 'fk_wms_transf_eventos_empresa_documento',
       'FOREIGN KEY (empresa_id, transferencia_id) REFERENCES estoque_transferencias (empresa_id, id)'),
      ('estoque_reservas', 'fk_wms_reservas_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id)'),
      ('estoque_reservas', 'fk_wms_reservas_empresa_local',
       'FOREIGN KEY (empresa_id, local_id) REFERENCES locais (empresa_id, id)')
    ) AS v(tabela, nome, ddl)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass('public.' || fk.tabela)
         AND conname = fk.nome
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s NOT VALID', fk.tabela, fk.nome, fk.ddl);
    END IF;
    -- NOT VALID preserva referências legadas sem abrir novas gravações inválidas.
    -- A validação integral só ocorre após saneamento auditado dos registros antigos.
  END LOOP;
END
$wms_foreign_keys$;

COMMENT ON INDEX uq_wms_transferencias_empresa_id IS
  'WMS 0136: chave composta de destino para referências de transferência limitadas à empresa.';

-- Migration forward-only: não remover estas FKs automaticamente em rollback.
-- Em falha de deploy, manter o schema e corrigir/rolar adiante a aplicação.
