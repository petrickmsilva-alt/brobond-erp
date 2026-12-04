-- 0137 — integridade multiempresa dos itens de vendas analíticas.
-- `sale_items` não tem empresa_id próprio: seu tenant é herdado de `sales`.
-- A FK simples product_id -> produtos(id) não impede misturar o produto de
-- uma empresa com a venda de outra. Este trigger fecha o caminho SQL direto,
-- inclusive conectores e rotinas internas que não passam pela API.
CREATE OR REPLACE FUNCTION brobond_validar_sale_item_tenant() RETURNS trigger AS $$
DECLARE
  empresa_venda INTEGER;
  empresa_produto INTEGER;
BEGIN
  SELECT empresa_id INTO empresa_venda FROM sales WHERE id = NEW.sale_id;
  IF NOT FOUND OR NEW.product_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT empresa_id INTO empresa_produto FROM produtos WHERE id = NEW.product_id;
  IF FOUND AND empresa_venda IS DISTINCT FROM empresa_produto THEN
    RAISE EXCEPTION 'Produto do item não pertence à empresa da venda.'
      USING ERRCODE = '23514', CONSTRAINT = 'sale_items_product_tenant_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sale_items_tenant_guard ON sale_items;
CREATE TRIGGER trg_sale_items_tenant_guard
  BEFORE INSERT OR UPDATE OF sale_id, product_id ON sale_items
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_sale_item_tenant();

-- Impede reatribuir o cabeçalho de uma venda para outro tenant quando já
-- existem itens cujo produto pertence à empresa original.
CREATE OR REPLACE FUNCTION brobond_validar_sales_tenant_update() RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id
     AND EXISTS (
       SELECT 1
         FROM sale_items si
         JOIN produtos p ON p.id = si.product_id
        WHERE si.sale_id = OLD.id
          AND p.empresa_id IS DISTINCT FROM NEW.empresa_id
     ) THEN
    RAISE EXCEPTION 'A venda não pode mudar de empresa enquanto houver produtos de outro tenant.'
      USING ERRCODE = '23514', CONSTRAINT = 'sales_items_tenant_update_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sales_tenant_update_guard ON sales;
CREATE TRIGGER trg_sales_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON sales
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_sales_tenant_update();
