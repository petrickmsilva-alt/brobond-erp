-- ============================================================================
-- 0130 — PERFORMANCE: LISTAGEM DE FULFILLMENT COMMERCE
--
-- A consulta de fulfillment filtra por empresa + estado e ordena por id DESC.
-- O índice existente (empresa_id, estado, atualizado_em DESC) atende o filtro,
-- mas não a ordenação por id, gerando sort adicional e piorando a paginação.
-- O índice de (empresa_id, id) não atende o predicado de estado.
--
-- A migração 0130 acompanha a refatoração do endpoint para uma consulta única
-- com JOIN/LEFT JOIN. É idempotente e não altera a independência semântica dos
-- conectores: canal e pedido externo continuam sendo dados da projeção
-- commerce_pedidos, enquanto venda, sale e rastreio são apenas fontes joined.
-- ============================================================================
CREATE INDEX IF NOT EXISTS commerce_pedidos_fulfillment_idx
  ON commerce_pedidos (empresa_id, estado, id DESC);
