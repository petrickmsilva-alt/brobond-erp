-- 0140 — integridade composta multiempresa das projeções Commerce.
--
-- As FKs simples garantiam que o registro pai existia, mas não impediam que
-- uma linha de uma empresa apontasse para um pai de outra empresa. As relações
-- abaixo são todas tenant-owned dos dois lados; o vínculo correto é
-- (empresa_id, id). Nenhum dado é reatribuído ou removido.
--
-- NOT VALID instala a proteção para novas gravações; VALIDATE verifica o
-- histórico. O preflight falha fechado e informa se houver vínculo cruzado.

DO $commerce_tenant_preflight$
DECLARE
  incompatibilidades BIGINT;
BEGIN
  SELECT
    (SELECT count(*) FROM commerce_pedidos c JOIN sales p ON p.id=c.sale_id
      WHERE c.sale_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_pedidos c JOIN vendas p ON p.id=c.venda_id
      WHERE c.venda_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_pedidos c JOIN gateway_cobrancas p ON p.id=c.cobranca_id
      WHERE c.cobranca_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_notificacoes c JOIN commerce_pedidos p ON p.id=c.pedido_id
      WHERE c.pedido_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_rastreio c JOIN vendas p ON p.id=c.venda_id
      WHERE c.venda_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_precos c JOIN produtos p ON p.id=c.produto_id
      WHERE c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_produtos c JOIN produtos p ON p.id=c.produto_id
      WHERE c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_publicacoes c JOIN produtos p ON p.id=c.produto_id
      WHERE c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_promocao_alvos c JOIN produtos p ON p.id=c.produto_id
      WHERE c.produto_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_promocao_alvos c JOIN commerce_promocoes p ON p.id=c.promocao_id
      WHERE c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM commerce_reconciliacao c JOIN produtos p ON p.id=c.produto_id
      WHERE c.produto_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id)
  INTO incompatibilidades;

  IF incompatibilidades > 0 THEN
    RAISE EXCEPTION
      'Migration 0140 bloqueada: % referências Commerce cruzam empresas. Reconciliar com evidência antes de reaplicar.',
      incompatibilidades;
  END IF;
END
$commerce_tenant_preflight$;

-- Chaves de destino compostas que ainda não existiam. A PK simples continua
-- sendo a identidade global; estes índices habilitam a FK tenant-aware.
CREATE UNIQUE INDEX IF NOT EXISTS sales_empresa_id_id
  ON sales (empresa_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS commerce_promocoes_empresa_id_id
  ON commerce_promocoes (empresa_id, id);

DO $commerce_tenant_fks$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('commerce_pedidos', 'fk_commerce_pedidos_empresa_sale',
       'FOREIGN KEY (empresa_id, sale_id) REFERENCES sales (empresa_id, id) ON DELETE SET NULL (sale_id)'),
      ('commerce_pedidos', 'fk_commerce_pedidos_empresa_venda',
       'FOREIGN KEY (empresa_id, venda_id) REFERENCES vendas (empresa_id, id) ON DELETE SET NULL (venda_id)'),
      ('commerce_pedidos', 'fk_commerce_pedidos_empresa_cobranca',
       'FOREIGN KEY (empresa_id, cobranca_id) REFERENCES gateway_cobrancas (empresa_id, id) ON DELETE SET NULL (cobranca_id)'),
      ('commerce_notificacoes', 'fk_commerce_notificacoes_empresa_pedido',
       'FOREIGN KEY (empresa_id, pedido_id) REFERENCES commerce_pedidos (empresa_id, id) ON DELETE SET NULL (pedido_id)'),
      ('commerce_rastreio', 'fk_commerce_rastreio_empresa_venda',
       'FOREIGN KEY (empresa_id, venda_id) REFERENCES vendas (empresa_id, id)'),
      ('commerce_precos', 'fk_commerce_precos_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id)'),
      ('commerce_produtos', 'fk_commerce_produtos_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id)'),
      ('commerce_publicacoes', 'fk_commerce_publicacoes_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id)'),
      ('commerce_promocao_alvos', 'fk_commerce_promocao_alvos_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id) ON DELETE CASCADE'),
      ('commerce_promocao_alvos', 'fk_commerce_promocao_alvos_empresa_promocao',
       'FOREIGN KEY (empresa_id, promocao_id) REFERENCES commerce_promocoes (empresa_id, id) ON DELETE CASCADE'),
      ('commerce_reconciliacao', 'fk_commerce_reconciliacao_empresa_produto',
       'FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos (empresa_id, id) ON DELETE SET NULL (produto_id)')
    ) AS v(tabela, nome, ddl)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass('public.' || fk.tabela)
         AND conname = fk.nome
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s NOT VALID', fk.tabela, fk.nome, fk.ddl);
    END IF;
  END LOOP;
END
$commerce_tenant_fks$;

ALTER TABLE commerce_pedidos VALIDATE CONSTRAINT fk_commerce_pedidos_empresa_sale;
ALTER TABLE commerce_pedidos VALIDATE CONSTRAINT fk_commerce_pedidos_empresa_venda;
ALTER TABLE commerce_pedidos VALIDATE CONSTRAINT fk_commerce_pedidos_empresa_cobranca;
ALTER TABLE commerce_notificacoes VALIDATE CONSTRAINT fk_commerce_notificacoes_empresa_pedido;
ALTER TABLE commerce_rastreio VALIDATE CONSTRAINT fk_commerce_rastreio_empresa_venda;
ALTER TABLE commerce_precos VALIDATE CONSTRAINT fk_commerce_precos_empresa_produto;
ALTER TABLE commerce_produtos VALIDATE CONSTRAINT fk_commerce_produtos_empresa_produto;
ALTER TABLE commerce_publicacoes VALIDATE CONSTRAINT fk_commerce_publicacoes_empresa_produto;
ALTER TABLE commerce_promocao_alvos VALIDATE CONSTRAINT fk_commerce_promocao_alvos_empresa_produto;
ALTER TABLE commerce_promocao_alvos VALIDATE CONSTRAINT fk_commerce_promocao_alvos_empresa_promocao;
ALTER TABLE commerce_reconciliacao VALIDATE CONSTRAINT fk_commerce_reconciliacao_empresa_produto;

-- Migration forward-only: não remover as garantias de tenant automaticamente.


-- Substituir as FKs simples pelas compostas já validadas. Mantê-las em
-- paralelo duplicaria os mesmos gatilhos de ação referencial sem acrescentar
-- garantia; as novas FKs preservam as ações ON DELETE anteriores.
ALTER TABLE commerce_pedidos DROP CONSTRAINT IF EXISTS commerce_pedidos_sale_id_fkey;
ALTER TABLE commerce_pedidos DROP CONSTRAINT IF EXISTS commerce_pedidos_venda_id_fkey;
ALTER TABLE commerce_pedidos DROP CONSTRAINT IF EXISTS commerce_pedidos_cobranca_id_fkey;
ALTER TABLE commerce_notificacoes DROP CONSTRAINT IF EXISTS commerce_notificacoes_pedido_id_fkey;
ALTER TABLE commerce_rastreio DROP CONSTRAINT IF EXISTS commerce_rastreio_venda_id_fkey;
ALTER TABLE commerce_precos DROP CONSTRAINT IF EXISTS commerce_precos_produto_id_fkey;
ALTER TABLE commerce_produtos DROP CONSTRAINT IF EXISTS commerce_produtos_produto_id_fkey;
ALTER TABLE commerce_publicacoes DROP CONSTRAINT IF EXISTS commerce_publicacoes_produto_id_fkey;
ALTER TABLE commerce_promocao_alvos DROP CONSTRAINT IF EXISTS commerce_promocao_alvos_produto_id_fkey;
ALTER TABLE commerce_promocao_alvos DROP CONSTRAINT IF EXISTS commerce_promocao_alvos_promocao_id_fkey;
ALTER TABLE commerce_reconciliacao DROP CONSTRAINT IF EXISTS commerce_reconciliacao_produto_id_fkey;
