-- 0141 — integridade tenant das relações sem empresa_id própria.
--
-- catalogo_compartilhamentos, catalogo_eventos e cotacao_decisoes herdam o
-- tenant de seus pais. As FKs simples preservam existência, mas não garantem
-- que cliente/produto/venda/compartilhamento pertençam ao mesmo tenant/pai.
-- Triggers validam os vínculos e usam FOR SHARE para serializar mudanças
-- concorrentes dos registros-pai.

DO $tenant_preflight$
DECLARE
  incompatibilidades BIGINT;
BEGIN
  SELECT
    (SELECT count(*) FROM catalogo_compartilhamentos s
       JOIN catalogos c ON c.id=s.catalogo_id
       JOIN clientes cl ON cl.id=s.cliente_id
      WHERE s.cliente_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM cl.empresa_id) +
    (SELECT count(*) FROM catalogo_eventos e
       JOIN catalogos c ON c.id=e.catalogo_id
       JOIN catalogo_compartilhamentos s ON s.id=e.compartilhamento_id
      WHERE e.compartilhamento_id IS NOT NULL AND s.catalogo_id IS DISTINCT FROM e.catalogo_id) +
    (SELECT count(*) FROM catalogo_eventos e
       JOIN catalogos c ON c.id=e.catalogo_id
       JOIN vendas v ON v.id=e.pedido_id
      WHERE e.pedido_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM v.empresa_id) +
    (SELECT count(*) FROM catalogo_eventos e
       JOIN catalogos c ON c.id=e.catalogo_id
       JOIN produtos p ON p.id=e.produto_id
      WHERE e.produto_id IS NOT NULL AND c.empresa_id IS DISTINCT FROM p.empresa_id) +
    (SELECT count(*) FROM cotacao_decisoes d
       JOIN vendas v ON v.id=d.venda_id
       JOIN clientes c ON c.id=d.cliente_id
      WHERE v.empresa_id IS DISTINCT FROM c.empresa_id OR v.cliente_id IS DISTINCT FROM d.cliente_id)
  INTO incompatibilidades;

  IF incompatibilidades > 0 THEN
    RAISE EXCEPTION
      'Migration 0141 bloqueada: % relações sem empresa_id própria contêm vínculos cross-tenant ou cross-parent. Corrija com evidência antes de reaplicar.',
      incompatibilidades;
  END IF;
END
$tenant_preflight$;

CREATE OR REPLACE FUNCTION brobond_validar_catalogo_compartilhamento_tenant()
RETURNS trigger AS $$
DECLARE
  empresa_catalogo INTEGER;
  empresa_cliente INTEGER;
BEGIN
  SELECT empresa_id INTO empresa_catalogo
    FROM catalogos WHERE id=NEW.catalogo_id FOR SHARE;
  IF NOT FOUND THEN RETURN NEW; END IF;

  IF NEW.cliente_id IS NOT NULL THEN
    SELECT empresa_id INTO empresa_cliente
      FROM clientes WHERE id=NEW.cliente_id FOR SHARE;
    IF FOUND AND empresa_cliente IS DISTINCT FROM empresa_catalogo THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='O cliente do compartilhamento não pertence à empresa do catálogo.',
              CONSTRAINT='catalogo_compartilhamentos_cliente_tenant_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_catalogo_compartilhamentos_tenant_guard ON catalogo_compartilhamentos;
CREATE TRIGGER trg_catalogo_compartilhamentos_tenant_guard
  BEFORE INSERT OR UPDATE OF catalogo_id, cliente_id ON catalogo_compartilhamentos
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_catalogo_compartilhamento_tenant();

CREATE OR REPLACE FUNCTION brobond_validar_catalogo_evento_tenant()
RETURNS trigger AS $$
DECLARE
  empresa_catalogo INTEGER;
  catalogo_compartilhamento INTEGER;
  empresa_pedido INTEGER;
  empresa_produto INTEGER;
BEGIN
  SELECT empresa_id INTO empresa_catalogo
    FROM catalogos WHERE id=NEW.catalogo_id FOR SHARE;
  IF NOT FOUND THEN RETURN NEW; END IF;

  IF NEW.compartilhamento_id IS NOT NULL THEN
    SELECT catalogo_id INTO catalogo_compartilhamento
      FROM catalogo_compartilhamentos WHERE id=NEW.compartilhamento_id FOR SHARE;
    IF FOUND AND catalogo_compartilhamento IS DISTINCT FROM NEW.catalogo_id THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='O compartilhamento do evento pertence a outro catálogo.',
              CONSTRAINT='catalogo_eventos_compartilhamento_parent_check';
    END IF;
  END IF;

  IF NEW.pedido_id IS NOT NULL THEN
    SELECT empresa_id INTO empresa_pedido FROM vendas WHERE id=NEW.pedido_id FOR SHARE;
    IF FOUND AND empresa_pedido IS DISTINCT FROM empresa_catalogo THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='A venda do evento não pertence à empresa do catálogo.',
              CONSTRAINT='catalogo_eventos_pedido_tenant_check';
    END IF;
  END IF;

  IF NEW.produto_id IS NOT NULL THEN
    SELECT empresa_id INTO empresa_produto FROM produtos WHERE id=NEW.produto_id FOR SHARE;
    IF FOUND AND empresa_produto IS DISTINCT FROM empresa_catalogo THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='O produto do evento não pertence à empresa do catálogo.',
              CONSTRAINT='catalogo_eventos_produto_tenant_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_catalogo_eventos_tenant_guard ON catalogo_eventos;
CREATE TRIGGER trg_catalogo_eventos_tenant_guard
  BEFORE INSERT OR UPDATE OF catalogo_id, compartilhamento_id, pedido_id, produto_id ON catalogo_eventos
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_catalogo_evento_tenant();

CREATE OR REPLACE FUNCTION brobond_validar_cotacao_decisao_tenant()
RETURNS trigger AS $$
DECLARE
  empresa_venda INTEGER;
  cliente_venda INTEGER;
  empresa_cliente INTEGER;
BEGIN
  SELECT empresa_id, cliente_id INTO empresa_venda, cliente_venda
    FROM vendas WHERE id=NEW.venda_id FOR SHARE;
  IF NOT FOUND THEN RETURN NEW; END IF;

  SELECT empresa_id INTO empresa_cliente
    FROM clientes WHERE id=NEW.cliente_id FOR SHARE;
  IF FOUND AND (
    empresa_cliente IS DISTINCT FROM empresa_venda OR
    cliente_venda IS DISTINCT FROM NEW.cliente_id
  ) THEN
    RAISE SQLSTATE '23514'
      USING MESSAGE='A decisão de cotação deve apontar para o cliente da venda no mesmo tenant.',
            CONSTRAINT='cotacao_decisoes_cliente_venda_tenant_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cotacao_decisoes_tenant_guard ON cotacao_decisoes;
CREATE TRIGGER trg_cotacao_decisoes_tenant_guard
  BEFORE INSERT OR UPDATE OF venda_id, cliente_id ON cotacao_decisoes
  FOR EACH ROW EXECUTE FUNCTION brobond_validar_cotacao_decisao_tenant();

-- Os pais são bloqueados com FOR SHARE durante a validação. Mudanças de
-- tenant nos pais aguardam a gravação filha ou são rejeitadas pela validação
-- da próxima gravação, evitando a corrida de leitura/insert.


-- A proteção também cobre mudanças posteriores nos pais. Sem isso, um UPDATE
-- de empresa_id poderia invalidar relações já aceitas pelos triggers filhos.
CREATE OR REPLACE FUNCTION brobond_guard_catalogos_tenant_update()
RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
    IF EXISTS (
      SELECT 1 FROM catalogo_compartilhamentos s
      JOIN clientes c ON c.id=s.cliente_id
      WHERE s.catalogo_id=OLD.id AND s.cliente_id IS NOT NULL
        AND c.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) OR EXISTS (
      SELECT 1 FROM catalogo_eventos e JOIN vendas v ON v.id=e.pedido_id
      WHERE e.catalogo_id=OLD.id AND e.pedido_id IS NOT NULL
        AND v.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) OR EXISTS (
      SELECT 1 FROM catalogo_eventos e JOIN produtos p ON p.id=e.produto_id
      WHERE e.catalogo_id=OLD.id AND e.produto_id IS NOT NULL
        AND p.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='O catálogo não pode mudar de empresa enquanto possuir relações de outro tenant.',
              CONSTRAINT='catalogos_tenant_references_update_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_catalogos_tenant_update_guard ON catalogos;
CREATE TRIGGER trg_catalogos_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON catalogos
  FOR EACH ROW EXECUTE FUNCTION brobond_guard_catalogos_tenant_update();

CREATE OR REPLACE FUNCTION brobond_guard_clientes_tenant_update()
RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id THEN
    IF EXISTS (
      SELECT 1 FROM catalogo_compartilhamentos s JOIN catalogos c ON c.id=s.catalogo_id
      WHERE s.cliente_id=OLD.id AND c.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) OR EXISTS (
      SELECT 1 FROM cotacao_decisoes d JOIN vendas v ON v.id=d.venda_id
      WHERE d.cliente_id=OLD.id
        AND (v.empresa_id IS DISTINCT FROM NEW.empresa_id OR v.cliente_id IS DISTINCT FROM OLD.id)
    ) THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='O cliente não pode mudar de empresa enquanto houver compartilhamentos ou decisões incompatíveis.',
              CONSTRAINT='clientes_tenant_references_update_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_clientes_tenant_update_guard ON clientes;
CREATE TRIGGER trg_clientes_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON clientes
  FOR EACH ROW EXECUTE FUNCTION brobond_guard_clientes_tenant_update();

CREATE OR REPLACE FUNCTION brobond_guard_vendas_tenant_update()
RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
    IF EXISTS (
      SELECT 1 FROM cotacao_decisoes d JOIN clientes c ON c.id=d.cliente_id
      WHERE d.venda_id=OLD.id
        AND (d.cliente_id IS DISTINCT FROM NEW.cliente_id OR c.empresa_id IS DISTINCT FROM NEW.empresa_id)
    ) OR EXISTS (
      SELECT 1 FROM catalogo_eventos e JOIN catalogos c ON c.id=e.catalogo_id
      WHERE e.pedido_id=OLD.id AND c.empresa_id IS DISTINCT FROM NEW.empresa_id
    ) THEN
      RAISE SQLSTATE '23514'
        USING MESSAGE='A venda não pode mudar de empresa/cliente enquanto houver eventos ou decisões incompatíveis.',
              CONSTRAINT='vendas_tenant_references_update_check';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_vendas_tenant_update_guard ON vendas;
CREATE TRIGGER trg_vendas_tenant_update_guard
  BEFORE UPDATE OF empresa_id, cliente_id ON vendas
  FOR EACH ROW EXECUTE FUNCTION brobond_guard_vendas_tenant_update();

CREATE OR REPLACE FUNCTION brobond_guard_produtos_catalogo_update()
RETURNS trigger AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id AND EXISTS (
    SELECT 1 FROM catalogo_eventos e JOIN catalogos c ON c.id=e.catalogo_id
    WHERE e.produto_id=OLD.id AND c.empresa_id IS DISTINCT FROM NEW.empresa_id
  ) THEN
    RAISE SQLSTATE '23514'
      USING MESSAGE='O produto não pode mudar de empresa enquanto estiver em eventos de catálogo de outro tenant.',
            CONSTRAINT='produtos_catalogo_tenant_update_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_produtos_catalogo_tenant_update_guard ON produtos;
CREATE TRIGGER trg_produtos_catalogo_tenant_update_guard
  BEFORE UPDATE OF empresa_id ON produtos
  FOR EACH ROW EXECUTE FUNCTION brobond_guard_produtos_catalogo_update();

CREATE OR REPLACE FUNCTION brobond_guard_compartilhamento_catalogo_update()
RETURNS trigger AS $$
BEGIN
  IF NEW.catalogo_id IS DISTINCT FROM OLD.catalogo_id AND EXISTS (
    SELECT 1 FROM catalogo_eventos e
    WHERE e.compartilhamento_id=OLD.id AND e.catalogo_id IS DISTINCT FROM NEW.catalogo_id
  ) THEN
    RAISE SQLSTATE '23514'
      USING MESSAGE='O compartilhamento não pode ser movido enquanto houver eventos vinculados ao catálogo anterior.',
            CONSTRAINT='catalogo_compartilhamentos_eventos_parent_update_check';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_catalogo_compartilhamentos_parent_update_guard ON catalogo_compartilhamentos;
CREATE TRIGGER trg_catalogo_compartilhamentos_parent_update_guard
  BEFORE UPDATE OF catalogo_id ON catalogo_compartilhamentos
  FOR EACH ROW EXECUTE FUNCTION brobond_guard_compartilhamento_catalogo_update();


-- A própria venda também deve referenciar um cliente da mesma empresa,
-- independentemente de haver decisão de cotação associada.
DO $venda_cliente_preflight$
DECLARE incompatibilidades BIGINT;
BEGIN
  SELECT count(*) INTO incompatibilidades
    FROM vendas v JOIN clientes c ON c.id=v.cliente_id
   WHERE v.cliente_id IS NOT NULL AND v.empresa_id IS DISTINCT FROM c.empresa_id;
  IF incompatibilidades > 0 THEN
    RAISE EXCEPTION
      'Migration 0141 bloqueada: % vendas apontam para clientes de outra empresa.',
      incompatibilidades;
  END IF;
END
$venda_cliente_preflight$;

DO $venda_cliente_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid='vendas'::regclass
       AND conname='fk_vendas_empresa_cliente'
  ) THEN
    ALTER TABLE vendas
      ADD CONSTRAINT fk_vendas_empresa_cliente
      FOREIGN KEY (empresa_id, cliente_id)
      REFERENCES clientes (empresa_id, id) NOT VALID;
  END IF;
END
$venda_cliente_fk$;
ALTER TABLE vendas VALIDATE CONSTRAINT fk_vendas_empresa_cliente;
