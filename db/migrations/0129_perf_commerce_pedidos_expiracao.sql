-- ============================================================================
-- 0129 — PERFORMANCE: EXPIRAÇÃO DE CHECKOUT (commerce_pedidos)
--
-- POR QUE ESTA MIGRAÇÃO EXISTE (evidência, não suposição)
-- ------------------------------------------------------
-- A varredura de checkouts vencidos roda a cada minuto, no processo web:
--
--   -- server/src/commerce/pedidos.ts:419
--   SELECT * FROM commerce_pedidos
--    WHERE estado IN ('AGUARDANDO_PAGAMENTO','PAGAMENTO_AUTORIZADO')
--      AND expira_em <= $1
--    ORDER BY expira_em, id
--    LIMIT 500
--
-- Os índices existentes na tabela (schema.sql) começam por `empresa_id`
-- (`empresa_id, chave_checkout`), `(empresa_id, estado, atualizado_em DESC)`,
-- `(empresa_id, sale_id)`, `(empresa_id, id)` e por `cobranca_id`. NENHUM
-- atende ao predicado: a consulta é global (sem empresa), filtra por estado e
-- ordena por `expira_em`. Resultado: Seq Scan na tabela inteira, uma vez por
-- minuto, para sempre — custo que cresce com o histórico de pedidos.
--
-- O índice abaixo é PARCIAL: só as linhas ainda sujeitas à varredura
-- (aguardando pagamento ou pagamento autorizado) entram no índice. Ele é
-- pequeno, cobre o filtro e a ordenação (`expira_em, id`) e não penaliza a
-- escrita de pedidos concluídos/cancelados, que ficam fora do predicado.
--
-- Idempotente: `CREATE INDEX IF NOT EXISTS` — reaplicar não custa nada.
-- ============================================================================

CREATE INDEX IF NOT EXISTS commerce_pedidos_expiracao_idx
  ON commerce_pedidos (expira_em, id)
  WHERE estado IN ('AGUARDANDO_PAGAMENTO', 'PAGAMENTO_AUTORIZADO');
