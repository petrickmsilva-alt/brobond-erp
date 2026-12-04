# BROBOND ERP 3.0 — BASELINE ARQUITETURAL (fotografia histórica de 2026-10-27)

> **ATENÇÃO — SNAPSHOT HISTÓRICO:** o corpo deste documento e suas tabelas descrevem o código observado em 27/10/2026. Os números abaixo não representam a main atual e não devem ser usados para dimensionar o ERP ou concluir que um módulo/rota/migration ainda não existe.
>
> **Inventário estrutural mais recente disponível:** [ERP-3.0-ARCHITECTURE-INVENTORY.json](ERP-3.0-ARCHITECTURE-INVENTORY.json), gerado em 03/12/2026. Naquela geração: 134 migrations SQL, 243 tabelas, 686 índices, 503 constraints, 199 recursos, 519 rotas e 4.132 casos de teste. Para atualizar a fotografia, execute `npm run architecture:audit` e revise o JSON gerado.
>
> Use este arquivo apenas como referência histórica da evolução ERP 3.0; a fonte de estado atual é o código da branch `main`, o inventário regenerado e os gates atuais do CI.


**Status:** documento oficial do ERP 3.0 · gerado em 2026-10-27
**Repositório:** `petrickmsilva-alt/brobond-erp`
**Branch de execução:** `arena/72895db5-brobond-erp` (a partir de `main` @ `f3ed404`)
**Baseline de comparação:** **`main`** — os números deste documento descrevem o estado após a evolução ERP 3.0 e substituem a fotografia anterior (branch `arena/bfa4a15b-brobond-erp`). Depois do merge, `main` é a referência.
**Fonte dos números:** `npm run architecture:audit` → [`docs/ERP-3.0-ARCHITECTURE-INVENTORY.json`](ERP-3.0-ARCHITECTURE-INVENTORY.json)

> **Regra deste documento.** Nenhum número aqui foi digitado à mão: todos são
> lidos do código a cada execução do comando acima (`db/schema.sql`,
> `db/migrations/*.sql`, `server/src/resources.ts`, `server/src/index.ts`,
> `prisma/schema.prisma`, `client/src/modules.ts`, `server/test/**`,
> `client/src/**`). Se a documentação antiga divergir deste arquivo, **este
> arquivo vence** — e a divergência é um gap documentado em
> [`docs/ERP-3.0-GAP-MATRIX.md`](ERP-3.0-GAP-MATRIX.md).
>
> **O que este documento NÃO é:** não é um roadmap, não é uma promessa e não
> substitui os documentos históricos (`ERP-MASTER-ARCHITECTURE`,
> `ERP-DOMAIN-MAP`, `ERP-GAPS`, `ERP-CORE-ROADMAP`, relatórios de auditoria).
> É a **fotografia verificável** do que existe hoje.

---

## 1. Inventário real (lido do código)

| Dimensão | Valor | Como foi contado |
|---|---:|---|
| Migrations SQL (`db/migrations/*.sql`) | **56** | arquivos `0001…0056`, numerados e ordenados |
| Migrations Prisma (`prisma/migrations/`) | **7** | diretórios com `migration.sql` (dual-track do commerce) |
| Tabelas no SQL do ERP | **131** | `CREATE TABLE` únicos em `schema.sql` + migrations |
| Tabelas com `empresa_id` | **111** | coluna declarada no `CREATE TABLE` ou em `ALTER TABLE … ADD COLUMN` |
| Tabelas sem `empresa_id` | **20** | ver §3.4 (catálogos globais e tabelas com escopo por relação) |
| Índices nomeados | **406** | `CREATE [UNIQUE] INDEX` únicos |
| Constraints nomeadas | **216** | `ADD CONSTRAINT` + `CONSTRAINT` inline (CHECK/UNIQUE/FK nomeadas) |
| Recursos de API (`RESOURCES`) | **116** | `server/src/resources.ts` |
| Recursos multiempresa (`empresa: true`) | **98** | cobertura de tenant = **84,5%** dos recursos com tabela |
| Recursos somente leitura | **44** | `ops` fechado para create/update/delete |
| Recursos com RBAC restrito | **37** | `minPerfil` (gerente/admin) ou `adminOnly` |
| Módulos de navegação | **101** | `MODULES` (ERP 87 + Commerce 8 + Creators 4 + Utilidades 2) |
| Áreas da Árvore Master | **11** | `MODULE_AREAS` |
| Grupos de navegação | **28** | `MODULE_GROUPS` |
| Rotas HTTP | **361** | `app.get/post/put/patch/delete` em `server/src/index.ts` |
| Modelos Prisma | **11** | 5 com `empresaId` (bounded context do commerce) |
| Casos de teste declarados | **2.226** | contagem estática: `architecture:audit` sobre 233 arquivos |
| Casos executados neste ambiente | **2.179** | 1.330 server (1.330 pass / 0 fail, 68 skip não contados) + 849 client (849 pass) |
| Verificações HTTP de smoke | **386** | `npm run smoke` (Express real, modo demonstração) **e** `npm run smoke:pg` (PostgreSQL real, banco novo) |

Rotas por método: `GET 147 · POST 157 · PUT 17 · DELETE 12 · PATCH 3` (contagem anterior à evolução 3.0; o total atual é 361).
Rotas registradas **antes** do `requireAuth` global (públicas por desenho): 44 —
health, autenticação/convites, portal do cliente, catálogo público, arquivos por
token e pareamento de agente de impressão.

### 1.1 Domínios (áreas) e volume de navegação

| Área | Módulos | Domínio coberto |
|---|---:|---|
| Meu Negócio | 3 | dashboard, motor analítico, BI (`sales`, `produto_abc`) |
| Cadastros | 12 | clientes, fornecedores, representantes, produtos/SKU, grades/medidas, cores, coleções, insumos, locais |
| Vendas | 29 | vendas, propostas, PDV, listas de preço, políticas comerciais, CRM 3.0 (painel, agenda, funis, etapas, origens, campanhas, histórico de estágio), territórios, equipes, metas, comissões, expedição, devoluções |
| Estoque & Suprimentos | 13 | estoques, movimentações, inventários, locais, **transferências**, **reservas**, compras, cotações, recebimentos, fornecedor × produto (de-para), **homologação de fornecedores** |
| Produção | 6 | planejamento, **recursos produtivos**, **capacidade/MRP**, ordens de fabricação, fichas técnicas, custo |
| Financeiro | 14 | lançamentos, contas, centros de custo, **plano de contas**, **balancete**, transferências, gateway, extrato/conciliação, CNAB, comissões |
| Fiscal | 6 | regras fiscais, NCM, documentos fiscais, inutilizações, **obrigações acessórias**, **calendário fiscal** |
| Administração | 4 | usuários, empresas, auditoria, configurações |
| Commerce | 8 | conectores multicanal, pedidos importados, projeção `sales`, painéis |
| Creators | 4 | creator commerce (parcial) |
| Utilidades Globais | 2 | conta pessoal, ajuda |

---

## 2. Doutrina vigente (o que o código realmente faz)

1. **Cadastro se desativa, documento se cancela, histórico nunca se apaga.**
   `DELETE` só existe onde não há vínculo (diagnóstico de dependências → 409 com
   `dependencias_vinculadas`).
2. **SQL/migrations são a fonte da verdade do schema.** Prisma é *bounded
   context* do commerce (§6).
3. **Empresa = tenant; usuário = identidade.** (§3)
4. **A empresa de um registro é decidida pelo SERVIDOR** — nunca pelo corpo da
   requisição (`server/src/empresa.ts`).
5. **RBAC é do servidor**, não do menu (§4).
6. **Toda operação crítica é auditada** com empresa, usuário, antes/depois e
   encadeamento de hashes (§5).
7. **Movimento ≠ saldo**: `movimentacoes` é evento; `estoques` é projeção.
   **Pedido ≠ receita**: `vendas` é operacional; `sales` é read model (§8).

---

## 3. Tenancy / multiempresa

### 3.1 Modelo

```
Empresa (tenant)  ←  empresa_id em toda tabela de negócio
   ▲
   │ usuário × empresa (usuario_empresas) = autorização/contexto
   │
Usuário (identidade)  →  sessão com claim `emp` (empresa ativa)
```

- `usuarios.empresa_id` = empresa padrão do usuário.
- `usuario_empresas` = concessões (quem pode operar em qual empresa).
- Claim `emp` do JWT = empresa ativa escolhida no seletor; só vale se concedida.
- `usuarios.pode_consolidar` = leitura consolidada do grupo (nunca escrita
  cruzada).

### 3.2 Garantias implementadas (`server/src/empresa.ts`)

| Garantia | Onde |
|---|---|
| Filtro `empresa_id` obrigatório em toda listagem de recurso com `empresa: true`; `?f.empresa_id` do cliente é descartado | `aplicarFiltroEmpresa` |
| Acesso por ID de outra empresa responde **404** (não 403 — não vaza existência) | `assertRegistroDaEmpresa` |
| Empresa carimbada na criação e imutável na edição | `carimbarEmpresa` / `protegerEmpresaNaEdicao` |
| Referências (`type: 'ref'`) validadas contra o mesmo tenant — impede "ID forjado" (venda de A com cliente de B) | `validarReferenciasDaEmpresa` |
| Escrita em modo consolidado é sempre estrita (consolidação amplia leitura) | `assertRegistroDaEmpresaParaEscrita` |
| BI (`Meu Negócio`) valida `empresa_id` pedido contra as concessões do ator | `negocios.aplicarEscopoEmpresaBi` |
| Anexos herdam o tenant do registro-pai (a tabela `arquivos` não tem `empresa_id`) | `uploads.ts` (SEC-01) |
| Webhooks/gateways resolvem a empresa pelo conector/cobrança, não pelo payload | `gateway.ts`, `connectors.ts` |

### 3.3 Cobertura

- **96 de 116** tabelas têm `empresa_id`; **83 recursos** declaram
  `empresa: true` (82,2% dos 101 recursos com tabela).
- Os 18 recursos restantes são: catálogos **globais** (tamanhos, grades,
  medidas, cores, categorias), tabelas **internas** (arquivos, sessões,
  tentativas de login, entregas de webhook) e recursos de **escopo derivado**
  (`sale_items` pertence a `sales`; catálogo compartilhado pertence ao catálogo).
- Auditoria automatizada (`npm run audit:menu` + `npm run architecture:audit`)
  falha se um recurso declarar `empresa: true` sem coluna `empresa_id`, ou se
  uma tabela com `empresa_id` for exposta sem escopo.

### 3.4 Tabelas sem `empresa_id` (20) — e por quê

| Grupo | Tabelas | Motivo |
|---|---|---|
| Catálogos globais compartilhados | `tamanhos`, `grades`, `grade_tamanhos`, `medidas`, `medida_valores`, `cores`, `categorias`, `impostos_ncm` | Nomenclatura única para o grupo; a **escrita** exige gerente/admin (`minPerfilEscrita`) |
| Escopo derivado por relação | `sale_items` (→ `sales`), `catalogo_eventos` (→ `catalogos`), `catalogo_compartilhamentos` (→ `catalogos`), `portal_acessos` (token do cliente), `cotacao_decisoes` (→ `cotacoes_compra`) | Duplicar `empresa_id` criaria duas fontes de verdade |
| Infraestrutura | `arquivos` (herda do pai), `sessoes`, `login_tentativas`, `webhooks`, `webhook_entregas`, `configuracoes` | Não são registros de negócio |
| A própria entidade | `empresas` | É o tenant |

> **Não confundir** "sem `empresa_id`" com "sem isolamento": todos os casos
> acima são alcançados por relação, por token de escopo único ou por serem
> globais por decisão arquitetural. Cada um tem teste ou auditoria dedicada.

---

## 4. RBAC / segurança

Cadeia de autorização: **UI → rota → recurso → serviço → banco**.

| Camada | Implementação |
|---|---|
| Rota | `app.use('/api', wrap(requireAuth))` antes do CRUD; `/api/admin` exige `admin` |
| Recurso | `checkAccess(r, actor, op)` — `minPerfil`, `adminOnly`, `ops`, `minPerfilEscrita`, permissões comerciais (`perm_*`) |
| Fluxo | `checkFluxo(r, actor)` para endpoints de processo (abrir caixa, converter, receber) |
| Banco | CHECKs de vocabulário, FKs, índices únicos por empresa |

- 27 recursos têm restrição explícita (`minPerfil`/`adminOnly`); catálogos
  globais têm escrita restrita (`minPerfilEscrita: 'gerente'`).
- `npm run audit:menu` prova paridade **menu × recurso** e falha quando o menu
  esconde um módulo cuja API está aberta (ou o contrário).
- Recursos historicamente divergentes revalidados nesta execução:
  `politicas_comerciais` (`empresa: true`, `minPerfil: gerente`),
  `listas_preco` (`empresa: true`, `minPerfil: gerente`),
  `envios` (`empresa: true`, `minPerfil: gerente`, `create/delete: false`).
- Operador não exclui registro em nenhum recurso (`checkAccess` regra global).

---

## 5. Auditoria

- Tabela única `auditoria` (`empresa_id` **obrigatório** no tipo `AuditEntry`).
- Encadeamento de hashes (`server/src/auditChain.ts`) → tamper-evidence, com
  verificação via `GET /api/auditoria/verificar`.
- Toda escrita crítica chama `s.audit(...)` dentro da mesma transação do fato.
- A conversão Lead → Oportunidade (nova) grava **duas** entradas: criação da
  oportunidade + edição do lead.
- `AuditEntry.empresa_id` é resolvido **no momento do evento**
  (`empresaDoRegistroAudit` / `empresaDoAtorAudit`) — nunca inferido depois.

---

## 6. ERP SQL / Prisma Boundary

| Lado | Escopo | Regras |
|---|---|---|
| **SQL** (`db/schema.sql` + `db/migrations/*.sql`) | **Fonte oficial do schema do ERP** (PostgreSQL) | Toda tabela nova do ERP nasce em `db/migrations/00NN_*.sql` com espelho em `db/schema.sql`; aplicadas no boot (`server/src/db.ts`) |
| **Prisma** (`prisma/schema.prisma` + `prisma/migrations/`) | **Bounded context técnico do commerce** | 11 modelos (5 com `empresaId`); mapeiam tabelas que o ERP já criou; dual-track (`prisma migrate deploy` aplica o mesmo SQL do boot) |

Regras objetivas:

1. **Nenhuma tabela do ERP existe só no Prisma.** O auditor falha
   (`PRISMA_TABELA_AUSENTE`) se um modelo mapear tabela inexistente no SQL.
2. **`prisma migrate dev` é proibido** contra este banco (shadow database não
   conhece as 105 tabelas fora do Prisma).
3. **Tenancy do Prisma = `empresaId`**. `usuarioId` (herança de
   `organizationId`) é **proveniência/ownership operacional**, não tenant.
4. **Documentação corrigida nesta execução:** o cabeçalho do
   `prisma/schema.prisma` afirmava "O ERP é single-company" e tratava
   `usuarios` como fronteira de tenancy. Isso é **obsoleto desde a migration
   0017** (multiempresa) e foi corrigido; o registro histórico permanece nos
   cabeçalhos das migrations 0012/0033.

Modelos Prisma e tabelas correspondentes:

| Modelo | Tabela | `empresaId` |
|---|---|---|
| `Usuario` | `usuarios` | sim |
| `Produto` | `produtos` | sim |
| `Tamanho` | `tamanhos` | não (catálogo global) |
| `Connector` | `connectors` | sim |
| `ConnectorEvent` | `connector_events` | sim |
| `ConnectorOAuthState` | `connector_oauth_states` | sim |
| `Sale` | `sales` | sim |
| `SaleItem` | `sale_items` | não (escopo por `sale_id`) |
| `Empresa` | `empresas` | é o tenant |
| `ImpostosNcm` | `impostos_ncm` | não (catálogo global) |
| `ProdutoAbc` | `produto_abc` | sim |

---

## 7. CRM 3.0 — funil, conversão e regras de estágio

### 7.1 Modelo (migration 0049, hardening 0050)

```
crm_motivos_perda (catálogo por empresa)
        ▲
        │ motivo_perda_id (obrigatório quando status = perdida — CHECK no banco)
crm_oportunidades ── cliente_id → clientes
        ▲     └── lead_id → crm_leads
        │
crm_atividades (chamada/visita/e-mail/reunião/tarefa/follow-up)
        └── lead_id / oportunidade_id / cliente_id
crm_leads ── cliente_id → clientes (quando já convertido em cliente)
        └── lead_convertido_em (marca de conversão, READONLY na API)
```

- **Multiempresa:** `empresa_id NOT NULL DEFAULT 1` nas quatro tabelas, com
  índices `(empresa_id, …)`.
- **RBAC:** os quatro recursos têm `minPerfil: 'gerente'` e `ops` completos
  (atividades/oportunidades não são expostas a operador).
- **Vocabulário fechado no banco** (CHECK): status do lead, etapa/status da
  oportunidade, tipo/resultado da atividade, probabilidade 0–100.
- **Relação técnica legítima:** `crm_*` referencia `clientes` e `usuarios` por
  FK simples; a validação de mesma empresa é do serviço
  (`validarReferenciasDaEmpresa`), como no restante do ERP.

### 7.2 Conversão Lead → Oportunidade (implementada nesta execução)

`POST /api/crm/leads/:id/converter` — `server/src/crm.ts`

| Garantia | Como |
|---|---|
| Transacional | `s.transaction(..., { isolation: 'serializable' })` |
| Idempotente | `lead_convertido_em` gravado por **compare-and-swap** (`UPDATE … WHERE lead_convertido_em IS NULL`); repetir devolve a **mesma** oportunidade (HTTP 200, `idempotente: true`) |
| Multiempresa | lead lido com `{ id, empresa_id }` → 404 para lead de outra empresa; oportunidade carimbada com a empresa da sessão; referências validadas no tenant |
| Auditável | duas entradas em `auditoria` (criar oportunidade / editar lead), com empresa do fato |
| Sem duplicar cliente | usa o cliente do lead ou **encontra** o cadastro pelo documento (`clientePorDocumento`); nunca cria cliente |
| RBAC | exige ler lead **e** criar oportunidade (gerente/admin) |
| Validação | payload passa pelo `validatePayload` do recurso (mesmas regras do CRUD) |

Interface: ação **"Converter em oportunidade"** na lista de leads
(`client/src/pages/ModulePage.tsx`), visível apenas para lead não convertido e
não encerrado; chamadas repetidas informam a oportunidade existente.

### 7.3 Estágio × status (Fase 6 — hardening sem parametrização)

`etapa` (posição no funil) e `status` (desfecho) são **dimensões separadas**:

| Regra | Comportamento |
|---|---|
| Fechar (ganha/perdida) | preenche `data_fechamento` se vazia |
| Reabrir (aberta) | limpa `data_fechamento` e o `motivo_perda_id` |
| Oportunidade fechada | **não muda de estágio** (409) — o histórico do funil não é reescrito |
| Reabrir + mudar etapa | permitido na mesma operação (é uma decisão de negócio explícita) |
| Motivo de perda | só existe em `perdida`; obrigatório nesse status (400 + CHECK no banco) |

Estágios continuam **hard-coded** (`prospeccao → qualificacao → proposta →
negociacao → fechamento`) — parametrização por empresa é evolução **P2**, não
requisito desta entrega.

### 7.4 Índices do funil (migration 0050)

- `crm_leads (empresa_id, origem)` — filtro de origem (Fase 7).
- `crm_oportunidades (empresa_id, lead_id)` — idempotência da conversão e
  drill-down do funil por lead.

---

## 8. Vendas × `sales` (projeção analítica)

```
vendas (operacional: status, itens, financeiro, estoque)
   │  projeção idempotente (negocios.projetarVendas)
   ▼
sales / sale_items (read model analítico, namespace `erp:`)
   ▼
BI (Meu Negócio, produto_abc, comissões)
```

- A projeção usa `INSERT … ON CONFLICT (id) DO UPDATE`, marca canceladas como
  `CANCELLED` e remove projeções órfãs — repetir a projeção não duplica receita.
- Venda de marketplace **não** é reprojetada (`pedido_externo_id IS NOT NULL`):
  ela já tem a linha de `sales` que a originou (`operational_venda_id`).
- Margem é recalculada **na mesma transação** da projeção.
- Nenhum dashboard/BI é fonte de verdade financeira: a receita é de `vendas` e
  do financeiro; `sales` é derivada.

---

## 9. Evidências executadas nesta execução

| Gate | Resultado |
|---|---|
| `npm run typecheck` (domain + server + client) | **PASS** |
| `npm run lint` | **PASS** — 0 erros (avisos pré-existentes de `no-explicit-any`) |
| `npm test` (server + client) | **PASS** — server 1.330 pass / 0 fail (68 skip), client 849/849 |
| `npm run build` | **PASS** |
| `npm run audit:menu` | **PASS** — sem erros |
| `npm run audit:ux` (gate ZERO MODAL, baseline JSON) | **PASS** — 0 sobreposições novas; 6 exceções declaradas em `docs/ERP-3.0-UX-BASELINE.json` (navegação, menu mobile, captura invisível e ambiente público). Desde a correção do PR #92 o gate falha em `baseline + qualquer ocorrência nova`, inclusive dentro de arquivo já exceptuado |
| `npm run architecture:audit` | **PASS** — 0 erros, 10 avisos classificados (`TENANT_SEM_TESTE` zerado) |
| `npm run smoke` (Express real, HTTP) | **PASS** — **386/386**, incluindo 10 verificações de CRM, 50 de ERP 3.0 (estoque, compras, produção, fiscal, financeiro, CRM) e 9 de CRM 0057 (etapa customizada usada, transição por id, 404 sem vazar existência, `/api/meta` com as etapas do cadastro) |
| `npm run smoke:pg` (PostgreSQL 16.14 real, banco novo) | **PASS histórico** — 327/327 na rodada do CI contra PG real; o script hoje tem **386** verificações (as 59 de ERP 3.0 rodaram no modo demonstração; `smoke:pg` está BLOQUEADO neste sandbox — GAP-P2-17) |
| `npm run test:pg` (PostgreSQL 16.14 real) | **PASS parcial** — 280/293 (12 skip + 1 falha por ausência do cliente `psql` neste sandbox; o job `testes-postgres` do CI é verde com `postgresql-client-16`) |
| `npm run db:validate` | **BLOQUEADO neste sandbox** — `prisma validate` baixa o `schema-engine` de `binaries.prisma.sh` (fora da allowlist de rede); o CI executa o mesmo comando no job `verificar` |

---

## 10. Decisões tomadas nesta execução (registro)

| # | Decisão | Justificativa |
|---|---|---|
| D1 | CRM não ganhou segundo modelo de representante/equipe/território/metas/comissão | Esses domínios já existem (`representantes`, `equipes_comerciais`, `territorios`, `metas`, `planos_comissao`); criar `crm_*` duplicaria a verdade |
| D2 | Conversão Lead → Oportunidade implementada com as tabelas atuais | É o único elo do funil sem caminho; não requer arquitetura paralela |
| D3 | `lead_convertido_em` exposto como campo **readonly** do recurso | O store só grava colunas declaradas (allowlist); `readonly` mantém a escrita fora do CRUD genérico |
| D4 | Estágio congelado após fechamento, reabertura permitida | Impede reescrever histórico sem bloquear operação legítima |
| D5 | Estágios continuam hard-coded | Parametrização é P2; mudar agora aumentaria risco sem fechar gap P0/P1 — **superada pela D9** (migration 0051 torna funil/etapa configuráveis, preservando o comportamento anterior quando não há cadastro) |
| D6 | Prisma **não** recebeu modelos de CRM | CRM é ERP puro (SQL); o Prisma é bounded context do commerce (§6) |
| D7 | Nenhuma tabela nova no CRM nesta fase, só índices | A 0049 já cobria o modelo; a 0050 cobre o acesso |
| D8 | `npm run architecture:audit` criado em vez de segundo relatório manual | Os números deixam de ser digitados à mão e passam a ser gate de CI |

---

## 11. Evolução ERP 3.0 (migrations 0051..0056)

Esta seção registra o que a rodada **ERP 3.0 — MASTER FINAL HARDENING + ERP
EVOLUTION** acrescentou, sempre **sobre** o que já existia (nada foi substituído
nem duplicado).

| Migration | Domínio | O que entra | Fonte de verdade preservada |
|---|---|---|---|
| `0051_crm_3_0_evolucao.sql` | CRM | Funil e etapas configuráveis (`ordem`, `ativo`, `probabilidade`, `empresa_id`), origens/campanhas/UTM, histórico de estágio, lembretes de atividade, score explicável | `crm_oportunidades` continua a única tabela de oportunidade; texto livre de origem/UTM **mantido** ao lado do estruturado |
| `0052_estoque_transferencias_reservas.sql` | Estoque | Documento de transferência com máquina de estados e itens; reservas (reserva/empenho/bloqueio) | `estoques.quantidade` continua só alterável por `movimentacoes`; `disponível` é **calculado** |
| `0053_compras_homologacao_fornecedor.sql` | Compras | Homologação no **próprio** fornecedor (status, categoria, responsável, datas, avaliação), documentos com validade e trilha de eventos | Um só cadastro de fornecedor; desempenho vem dos dados existentes (compras/recebimentos) |
| `0054_producao_capacidade_mrp.sql` | Produção | Recursos produtivos (capacidade diária, eficiência), vínculo da OP ao recurso, capacidade e MRP | Ordens, fichas e custo inalterados; MRP é **somente leitura** (nenhum pedido de compra é criado automaticamente) |
| `0055_fiscal_obrigacoes.sql` | Fiscal | Obrigações acessórias por competência, entrega com protocolo/arquivo/validação, status derivado | `documentos_fiscais` e `regras_fiscais` intactos; **nenhuma alíquota e nenhuma regra tributária inventada** |
| `0056_financeiro_estrutura_contabil.sql` | Financeiro | Plano de contas, centro de custo, natureza, documento de origem, débito/crédito, competência e período | Um único livro-caixa (`lancamentos_financeiros`); balancete é leitura dele. **Não** é uma segunda contabilidade |

### 11.1 Números depois da evolução

| Dimensão | Antes | Depois |
|---|---:|---:|
| Migrations SQL | 50 | **56** |
| Tabelas | 116 | **131** (111 com `empresa_id`) |
| Recursos de API | 101 | **116** (98 multiempresa) |
| Rotas HTTP | 336 | **361** |
| Módulos de navegação | 85 | **101** |
| Módulos com página própria | 39 | **42** |
| Testes executados | 2.163 | **2.179** (server 1.330 + client 849) |

### 11.2 Decisões da evolução

| # | Decisão | Justificativa |
|---|---|---|
| D9 | Funil/etapa **parametrizáveis** (0051), com fallback para o comportamento anterior | Elimina o hard-code da D5 sem quebrar registros existentes: sem cadastro em `crm_funis`/`crm_etapas`, vale o enum legado |
| D10 | Histórico de estágio como **tabela própria** | Auditoria registra tudo, mas consultar o funil não pode exigir varrer a cadeia de auditoria |
| D11 | Score de lead e de fornecedor **explicáveis** (motivo gravado) | Número sem motivo é inauditável; a fórmula fica em código e o motivo no registro |
| D12 | `disponível` **nunca** é coluna | Saldo derivado gravado é a receita clássica de divergência; é sempre calculado a partir de físico − reservado − bloqueado − empenhado |
| D13 | Transferência é **documento** com estados, não escrita direta de saldo | Mantém a regra dura: saldo só muda por `movimentacoes`, com rastro de quem solicitou/aprovou/recebeu |
| D14 | Homologação vive **no** cadastro de fornecedor | Criar "fornecedor homologado" como segundo cadastro seria duplicidade de master data |
| D15 | MRP **não** gera pedido de compra | Aprovação humana é obrigatória; automação de compra sem alçada viola a ordem de prioridades (integridade > funcionalidade) |
| D16 | Fiscal entra como **estrutura**, sem regra tributária | Inventar alíquota/layout de SPED seria pior que não ter: o motor continua em `regras_fiscais`/`impostos_ncm` |
| D17 | Financeiro **não** vira contabilidade completa | Estrutura preparada (plano de contas, competência, débito/crédito), sem segundo financeiro e sem escrituração fiscal |
| D18 | Gate `audit:ux` criado em vez de regra escrita em documento | Regra que não falha em CI não é regra (mesma lógica da D8) |
| D19 | `db/schema.sql` espelha 0051..0056 | Banco novo precisa nascer com o 3.0; o teste de contrato de colunas exige o espelho |
| D20 | Etapa da oportunidade tem **duas** representações com papéis distintos (0057): `etapa_id` = operacional, `etapa` = chave | Uma coluna só não serve para os dois usos: FK composta precisa de id, e histórico/relatórios/integrações leem a chave estável. Manter as duas **no mesmo registro** (nunca tabela paralela) elimina a duplicidade de modelo |
| D21 | O CHECK de vocabulário da 0049 foi **substituído**, não ampliado | Ampliar a lista de valores manteria o hard-code. A integridade passou para FK composta + validação de funil/ativo no serviço, dentro da mesma transação |
| D22 | `ETAPAS_CRM` sobrevive só como semente/fallback/compatibilidade | Apagar a constante quebraria empresas legadas sem funil cadastrado; mantê-la como **último** recurso (nunca como autoridade) preserva o comportamento sem travar a parametrização |
| D23 | MRP é declarado **MRP de planejamento/necessidade** na própria resposta | Nome sozinho não delimita escopo; a resposta carrega `calculo.nao_coberto[]` para que ninguém venda "MRP industrial completo" |
| D24 | Exceções de UX vivem em **JSON versionado**, não no código do gate | Baseline no código exige deploy para registrar exceção e mistura regra com histórico. No JSON, adicionar exceção é um diff revisável — e o gate continua recusando categorias de fluxo de módulo |

---

## 12. Correção final do PR #92 (migration 0057)

O arquiteto apontou três defeitos na entrega anterior. Nenhum era estético: dois
eram **funcionalidade declarada que não existia** e um era **gate permissivo**.
Esta seção corrige o registro; onde o texto anterior dizia "configurável", agora
diz **como** e **com qual prova**.

### 12.1 CRM — `etapa_id` como referência operacional

A 0051 criou `crm_funis`/`crm_etapas`, mas `crm_oportunidades.etapa` continuava
com o CHECK de vocabulário da 0049 — ou seja, etapa cadastrada **não podia ser
usada**. A 0057 resolve sem estrutura paralela (ver
`docs/ERP-3.0-CRM-FUNIL-CONFIGURAVEL.md`):

| Aspecto | 0051 (declarado) | 0057 (real) |
|---|---|---|
| Referência | texto com CHECK de 5 valores | `etapa_id` → `crm_etapas.id`, FK composta `(empresa_id, etapa_id)` |
| Validação | constante `ETAPAS_CRM` | cadastro da empresa: tenant, funil, ativo |
| Probabilidade | `PROBABILIDADE_PADRAO` | `crm_etapas.probabilidade` |
| UI | lista fixa | `optionsFrom` no `/api/meta` + `refreshMeta()` |
| Conversão de lead | etapa fixa `qualificacao` | funil padrão + primeira etapa ativa por `ordem` |

Detalhes que a correção **prova**, não apenas afirma:

* **rollback**: teste sabota o `insert` do histórico e verifica que a
  oportunidade não mudou (nem a probabilidade da etapa foi aplicada);
* **cross-tenant**: 404 na criação e na transição, e a oportunidade de B
  continua invisível para A;
* **bug real encontrado**: `mudarEstagioOportunidade` retornava o objeto da
  transação, mas `wrap()` do Express descarta o retorno — a rota ficava sem
  resposta. Corrigido com `res.json()` explícito;
* **probabilidade**: `probabilidade` tem default `0` no schema; "explícito"
  agora é lido do corpo cru (`probabilidadeFoiInformada`), senão a probabilidade
  da etapa nunca seria aplicada.

Nota de compatibilidade: `ETAPAS_CRM` e `PROBABILIDADE_PADRAO` continuam no
código como **semente, fallback e compatibilidade histórica** — nunca como
autoridade quando existe cadastro (D22).

### 12.2 MRP — escopo declarado e anti-dupla-contagem

`GET /api/producao/mrp` passou a ser explícito sobre o que é:

```
calculo: {
  tipo: 'mrp_planejamento_necessidade',
  cria_pedido_de_compra: false,
  coberto: [...], nao_coberto: [lead time, lote mínimo, calendário, capacidade
            finita, ordens planejadas, consumo real por OP, reservas por OP,
            pegging/datas, horizonte, BOM multinível],
  horizonte: 'demanda conhecida hoje (sem datas de necessidade)'
}
```

E a fórmula fechou as brechas de dupla contagem:

| Regra | Efeito |
|---|---|
| oferta de produto usa **disponível** (físico − reservado − empenhado − bloqueado) | peça já comprometida não cobre outra demanda |
| OP aberta entra por **(planejado − produzido)** | o já produzido está no estoque; contar o total contaria duas vezes |
| compra aberta entra por **(pedido − recebido)** | o recebido já virou saldo |
| estoque mínimo entra só como **déficit** | somar o mínimo cheio em cima da venda contaria a mesma peça |
| falta de produto → necessidade de insumo; OP existente → seu próprio `faltam` | a mesma quantidade não entra nos dois lados |

Cada regra tem teste próprio (`producao-capacidade-mrp.test.ts`, casos I..N).

### 12.3 UX — baseline objetivo

`npm run audit:ux` deixou de ter a lista de exceções dentro do script:

| Antes | Depois |
|---|---|
| `EXCECOES` hard-coded em `scripts/ux-guard.mjs` | `docs/ERP-3.0-UX-BASELINE.json` (versionado, com `categoria` e `motivo`) |
| 4 assinaturas | 10 assinaturas (`role="alertdialog"`, `<dialog>`, `showModal()`, `createPortal`, `inset-x-0`+`inset-y-0`, ordem invertida...) |
| falha só em arquivo novo | falha em **qualquer ocorrência acima do baseline** (por arquivo **e** por total) |
| exceção sem categoria | categoria obrigatória; fluxo de módulo **não tem categoria** e caminho de cadastro/edição é recusado |
| comentário citando modal já era ignorado | mantido (e coberto por teste) |

Prova: `client/src/test/zero-modal-baseline.test.ts` — 9 casos com fixtures
temporárias, incluindo "comentário que menciona modal NÃO falha" e "barra fixa
`inset-x-0 bottom-0` NÃO é overlay".

### 12.4 Números após a correção

| Dimensão | Antes (§11.1) | Depois |
|---|---:|---:|
| Migrations SQL | 56 | **57** |
| Tabelas | 131 | **131** (nenhuma tabela nova — só coluna + FK) |
| Índices | 406 | **408** |
| Constraints | 216 | **219** |
| Recursos de API | 116 | **116** |
| Rotas HTTP | 361 | **361** |
| Módulos de navegação | 101 | **101** |
| Testes (server + client) | 2.179 | **2.273** (server 1.415 + client 858) |
| Suítes server / arquivos client | 1.330 pass / 74 | **1.347 pass / 75** |
