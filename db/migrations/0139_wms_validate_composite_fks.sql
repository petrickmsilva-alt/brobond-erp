-- 0139 — validação histórica das FKs compostas de tenancy do WMS.
--
-- A migration 0136 instalou estas sete FKs como NOT VALID para proteger
-- INSERT/UPDATE novos sem impor uma varredura imediata sobre o legado.
-- A auditoria read-only de produção em 2026-12-08 encontrou zero referências
-- inválidas nas sete relações e as tabelas WMS estavam sem registros.
--
-- VALIDATE CONSTRAINT falha de forma segura se qualquer vínculo histórico
-- cruzado existir. Não há UPDATE/DELETE nem correção automática de dados.
-- PostgreSQL valida cada constraint sem bloquear INSERT/UPDATE normais.

ALTER TABLE estoque_transferencias
  VALIDATE CONSTRAINT fk_wms_transferencias_empresa_origem;

ALTER TABLE estoque_transferencias
  VALIDATE CONSTRAINT fk_wms_transferencias_empresa_destino;

ALTER TABLE estoque_transferencia_itens
  VALIDATE CONSTRAINT fk_wms_transf_itens_empresa_documento;

ALTER TABLE estoque_transferencia_itens
  VALIDATE CONSTRAINT fk_wms_transf_itens_empresa_produto;

ALTER TABLE estoque_transferencia_eventos
  VALIDATE CONSTRAINT fk_wms_transf_eventos_empresa_documento;

ALTER TABLE estoque_reservas
  VALIDATE CONSTRAINT fk_wms_reservas_empresa_produto;

ALTER TABLE estoque_reservas
  VALIDATE CONSTRAINT fk_wms_reservas_empresa_local;

DO $wms_validate_assert$
DECLARE
  pendentes TEXT;
BEGIN
  SELECT string_agg(c.conname, ', ' ORDER BY c.conname)
    INTO pendentes
    FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
   WHERE n.nspname = 'public'
     AND c.conname = ANY (ARRAY[
       'fk_wms_transferencias_empresa_origem',
       'fk_wms_transferencias_empresa_destino',
       'fk_wms_transf_itens_empresa_documento',
       'fk_wms_transf_itens_empresa_produto',
       'fk_wms_transf_eventos_empresa_documento',
       'fk_wms_reservas_empresa_produto',
       'fk_wms_reservas_empresa_local'
     ])
     AND NOT c.convalidated;

  IF pendentes IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 0139 incompleta: constraints WMS ainda NOT VALID: %', pendentes;
  END IF;
END
$wms_validate_assert$;
