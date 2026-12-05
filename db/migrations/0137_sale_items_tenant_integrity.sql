-- 0137 — integridade multiempresa dos itens de vendas analíticas.
-- Falha fechada: não instalar a proteção deixando referências cruzadas
-- históricas silenciosamente existentes. O operador precisa reconciliar dados
-- ambíguos antes de reaplicar esta migration.
DO $$
DECLARE
  incompatibilidades BIGINT;
BEGIN
  LOCK TABLE sale_items IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE produtos IN SHARE ROW EXCLUSIVE MODE;
  SELECT COUNT(*) INTO incompatibilidades
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN produtos p ON p.id = si.product_id
   WHERE s.empresa_id IS DISTINCT FROM p.empresa_id;

  IF incompatibilidades > 0 THEN
    RAISE EXCEPTION
      'Migration 0137 bloqueada: % itens de venda apontam para produtos de outra empresa. Corrija os vínculos com evidência antes de reaplicar.',
      incompatibilidades;
  END IF;
END;
$$;

-- `sale_items` não tem empresa_id próprio: seu tenant é herdado de `sales`.
-- A FK simples product_id -> produtos(id) não impede misturar o produto de
-- uma empresa com a venda de outra. Este trigger fecha o caminho SQL direto,
-- inclusive conectores e rotinas internas que não passam pela API.
CREATE OR REPLACE FUNCTION brobond_validar_sale_item_tenant() RETURNS trigger AS $$
DECLARE
  empresa_venda INTEGER;
  empresa_produto INTEGER;
BEGIN
  SELECT empresa_id INTO empresa_venda FROM sales WHERE id = NEW.sale_id FOR SHARE;
  IF NOT FOUND OR NEW.product_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT empresa_id INTO empresa_produto FROM produtos WHERE id = NEW.product_id FOR SHARE;
  IF FOUND AND empresa_venda IS DISTINCT FROM empresa_produto THEN
    RAISE SQLSTATE '23514'
      USING MESSAGE = 'Produto do item não pertence à empresa da venda.', CONSTRAINT = 'sale_items_product_tenant_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sale_items_tenant_guard ON sale_items;
CREATE TRIGGER trg_sale_items_tenant_guard
  BEFORE INSERT OR UPDATE OF sale_id, product_id ON sale_items
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_sale_item_tenant();

-- Impede mover um produto para outra empresa enquanto houver vendas
-- analíticas que o referenciem. O FOR SHARE no trigger de sale_items e o lock
-- exclusivo implícito do UPDATE serializam as duas direções da corrida.
CREATE OR REPLACE FUNCTION brobond_validar_produto_sale_items_tenant_update() RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
    IF EXISTS (SELECT 1 FROM sale_items WHERE product_id = OLD.id) THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE = 'O produto não pode mudar de empresa enquanto estiver referenciado por itens de venda.', CONSTRAINT = 'produtos_sale_items_tenant_update_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_produtos_sale_items_tenant_update_guard ON produtos;
CREATE TRIGGER trg_produtos_sale_items_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON produtos
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_produto_sale_items_tenant_update();

-- Impede reatribuir o cabeçalho de uma venda para outro tenant quando já
-- existem itens cujo produto pertence à empresa original.
CREATE OR REPLACE FUNCTION brobond_validar_sales_tenant_update() RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
    -- Serializa a troca de tenant contra INSERT/UPDATE de sale_items, que
    -- mantém FOR SHARE na mesma linha de sales durante a validação.
    PERFORM 1 FROM sales WHERE id = OLD.id FOR UPDATE;

    IF EXISTS (
       SELECT 1
         FROM sale_items si
         JOIN produtos p ON p.id = si.product_id
        WHERE si.sale_id = OLD.id
          AND p.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE = 'A venda não pode mudar de empresa enquanto houver produtos de outro tenant.', CONSTRAINT = 'sales_items_tenant_update_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sales_tenant_update_guard ON sales;
CREATE TRIGGER trg_sales_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON sales
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_sales_tenant_update();
