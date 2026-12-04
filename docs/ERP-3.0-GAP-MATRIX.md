# BROBOND ERP 3.0 — MATRIZ DE GAPS (rodadas históricas de 27 e 28/10/2026)

> **ATENÇÃO — DOCUMENTO HISTÓRICO:** §§1–9 registram a rodada de 27/10/2026; §10 registra a rodada PR #95 de 28/10/2026. Os números e estados "aberto/fechado" pertencem a essas rodadas e não representam o backlog atual da main. Não reabra nem encerre itens com base apenas neste documento.
>
> Para o estado estrutural mais recente disponível, consulte [ERP-3.0-ARCHITECTURE-INVENTORY.json](ERP-3.0-ARCHITECTURE-INVENTORY.json), gerado em 03/12/2026, e execute `npm run architecture:audit` antes de atualizar qualquer classificação.


**Gerado em:** 2026-10-27 · **Branch:** `arena/72895db5-brobond-erp` · **Baseline de comparação:** **`main`**
**Última atualização:** rodada *PR #95 — AUDITORIA INTEGRAL E HARDENING FINAL* (28/10/2026, migrations 0063–0067) — ver §10
**Rodada anterior:** *ERP 3.0 — MASTER FINAL HARDENING + ERP EVOLUTION* (migrations 0051..0056) — ver §8
**Baseline real:** [`docs/ERP-3.0-ARCHITECTURE-BASELINE.md`](ERP-3.0-ARCHITECTURE-BASELINE.md) + [`docs/ERP-3.0-ARCHITECTURE-INVENTORY.json`](ERP-3.0-ARCHITECTURE-INVENTORY.json)
**Como regenerar os números:** `npm run architecture:audit`

## Classificação

| Nível | Significado |
|---|---|
| **P0** | Segurança, integridade de dados ou bloqueador de operação. Impede homologação. |
| **P1** | Necessário para o ERP 3.0 ficar consistente (ou evidência obrigatória ausente). |
| **P2** | Evolução planejada — não bloqueia a operação atual. |
| **P3** | Desejável / produto futuro. |

> **Regra de honestidade.** Gap não é "o que seria bom ter"; é o que **foi
> verificado** como ausente, com o caminho de verificação indicado. Onde a
> evidência não pôde ser executada neste ambiente, o item aparece como
> **BLOQUEADO** — nunca como "aprovado".

---

## 1. Resumo

| Nível | Abertos | Fechados nesta execução |
|---|---:|---:|
| **P0** | **0** | 0 |
| **P1** | **0** | 3 |
| **P2** | **16** | 11 (7 da rodada anterior + 4 na evolução 3.0) |
| **P3** | **4** | 1 |

> Números atualizados na rodada ERP 3.0: a evolução **fechou** GAP-P2-02,
> P2-03, P2-05, P2-06, P2-08, P2-09, P2-10 e P3-01/P3-02, e **abriu** gaps
> novos e honestos (§8.3) — porque implementar estrutura contábil/fiscal expõe
> o que ainda falta. Nenhum gap foi fechado por decreto: cada um traz a
> evidência executada.
>
> Na **correção final do PR #92** (§9) os números P2 vão de **12 → 16** e P3 de
> **3 → 4**: três gaps novos e específicos do que a correção **não** fez
> (reordenação visual de funil, versionamento de rótulo de etapa, validação de
> `chave` legada) mais um de unidade de medida no MRP. A correção também
> **reclassificou** GAP-P2-02: estava dado como fechado em 0051 e só passou a
> ser verdade em 0057 — declarar "fechado" antes da prova foi o defeito.

**Nenhum gap P0 foi encontrado** no escopo auditado (tenancy, RBAC, conversão
CRM, projeção de vendas, anexos, webhooks). Isso **não é prova de ausência
absoluta** — é o resultado das verificações listadas em §3 e dos gates de §4.

---

## 2. Gaps P1 — fechados nesta execução

> Esta rodada fechou os dois P1 que estavam abertos e **encontrou e fechou um
> terceiro**, revelado pelo próprio gate (o P1-06, defeito intermitente de
> concorrência na ingestão). O que segue é a evidência **executada**, com os
> comandos e os números reais — inclusive a única verificação que permanece
> impossível neste sandbox.

### GAP-P1-01 — Evidência de PostgreSQL real · **FECHADO**

| Campo | Valor |
|---|---|
| Domínio | Infraestrutura de teste / evidência de release |
| Sintoma (antes) | `test:pg`, `smoke:pg` e `db:validate` não rodavam no ambiente de trabalho: sem servidor PostgreSQL e sem acesso a `binaries.prisma.sh` |
| Como foi fechado | PostgreSQL **16.14 real** (binários `embedded-postgres` 16.14.0-beta.17) subiu em `127.0.0.1:5433`; banco **novo e vazio** por rodada; a suíte inteira do job `testes-postgres` foi executada |
| Evidência local — `npm run test:pg` | **293 testes · 280 pass · 12 skip · 1 fail** (detalhe abaixo) |
| Evidência local — `npm run smoke:pg` | **327/327 PASS** contra PostgreSQL real em banco criado do zero (migrate + `ensureAdmin` automáticos, zero SQL manual). O script passou a ter **386** verificações (50 da evolução 3.0 + 9 da correção 0057, ambas validadas no modo demonstração; `smoke:pg` está bloqueado neste sandbox — GAP-P2-17) |
| Evidência local — `npm run db:validate` | **BLOQUEADO**: `prisma validate` baixa `schema-engine` de `binaries.prisma.sh` (fora da allowlist de rede do sandbox). O CI executa `npx prisma validate` como passo do job `verificar` |
| Evidência de CI | runs **40578401850** (`f3bf3f8`) e **40569720909** (`ab6e254`): job `testes-postgres` ✓ (PG 16.14 oficial + `psql`; passos `test:pg` e `smoke:pg` verdes) e job `verificar` ✓ (inclui `npx prisma validate`). O run **40579160432** foi vermelho por um defeito real de concorrência — ver `GAP-P1-06` |
| Falha local remanescente (não mascarada) | `PROD-DB-01.5.3 — o executor recusa cópia defasada do script 005` (`server/test/pg/prod-db-01-521-gate-classe-c.test.ts`): `spawnSync(psql …)` → `exec: psql: not found`, exit 127. O pacote de binários disponível aqui traz `initdb`/`pg_ctl`/`postgres` e **não** traz o cliente `psql`; os 12 `# SKIP` da rodada têm a mesma causa (`binário psql indisponível; no CI ele é instalado (postgresql-client-16)`). No CI, com `postgresql-client-16` instalado, o mesmo teste passa — é o que o job verde de `ab6e254` mostra |
| O que **não** foi feito | Não relaxei a asserção de versão (`server_version_num = 160014`), não converti o teste em skip e não substituí nada por mock para "fechar verde" |
| Severidade residual | **Nenhuma de código.** Dívida de ambiente: o sandbox não tem cliente `psql` |

### GAP-P1-02 — Isolamento A × B nominal em 22 recursos · **FECHADO**

| Campo | Valor |
|---|---|
| Domínio | Tenancy / testes |
| Sintoma (antes) | `npm run architecture:audit` listava **22** recursos `empresa: true` sem teste que os citasse nominalmente (regra `TENANT_SEM_TESTE`) |
| Como foi fechado | Um caso nominal por recurso, em duas camadas: serviço (`server/test/multiempresa-nominal.test.ts`, 155 casos) e HTTP real sobre PostgreSQL (`server/test/pg/multiempresa-nominal-http.test.ts`, 15 casos) cobrindo os **11** recursos do gap que têm rota pública — 10 com CRUD e `inutilizacoes_fiscais` somente leitura |
| Recursos cobertos (22) | `fornecedor_contatos`, `produto_composicao`, `regras_fiscais`, `documentos_fiscais_eventos`, `inutilizacoes_fiscais`, `importacoes_nfe`, `categorias_financeiras`, `investidores`, `aportes`, `recorrencias_financeiras`, `centros_custo`, `transferencias_financeiras`, `listas_preco_historico`, `proposta_itens`, `proposta_eventos`, `compra_recebimento_itens`, `print_pairing_codes`, `print_agent_nonces`, `print_terminals`, `planos_comissao`, `regras_comissao`, `venda_atribuicao` |
| O que cada caso prova | A cria/lê/lista/edita/(exclui) o próprio registro **e** o registro é dela no banco; B **não lê** (404), **não lista** (`total = 0`), **não edita** (404 + registro idêntico) e **não exclui** (404 + registro intacto). Depois disso A ainda edita e exclui — ou seja, o bloqueio de B vem do **recorte de empresa**, não de o registro ser imutável. Na camada HTTP, as fixtures da A (fornecedor, cliente, conta, representante, venda) também são inacessíveis para B, e a trilha de auditoria da A não aparece para B (403 por RBAC ou lista vazia) |
| Semântica preservada | 404 (não 403) para registro de outra empresa — o ERP não confirma existência de dado alheio. Recursos `internal`/append-only continuam sem rota pública (`GET /api/print_terminals` → 404) e continuam recusando escrita pelo próprio contrato |
| Evidência do audit | `TENANT_SEM_TESTE`: **22 → 0**. Avisos totais do `architecture:audit`: **32 → 10** (nenhum deles de tenancy) |
| Falhas de produto encontradas | **Nenhuma de isolamento.** O que os testes acharam foram divergências de **contrato de payload** entre modo memória e PostgreSQL — `planos_comissao` exige `vigencia_inicio`/`padrao` (o `INSERT` do `pgstore` envia a coluna explicitamente; o modo memória preenche o default) e `NUMERIC` volta como `"7.0000"` —, tratadas no próprio teste, sem tocar em código de produção |
| Severidade residual | **Nenhuma.** `GAP-P2-12` (duplicata deste item) também é baixado |

### GAP-P1-06 — Reentrega simultânea do mesmo pedido derrubava a ingestão · **FECHADO**

| Campo | Valor |
|---|---|
| Domínio | Commerce / ingestão de marketplace (webhook "at-least-once") |
| Como apareceu | O gate de PostgreSQL ficou vermelho no CI **da rodada anterior** (`40579160432`, commit só de documentação): `not ok — P0-02 … duplicate key value violates unique constraint "sales_empresa_usuario_channel_external_order_id_key"` (`23505`) |
| Causa | `upsertIngestedSale` arbitra o `ON CONFLICT` por `reference`, mas o PostgreSQL verifica os índices únicos na **ordem de criação** da tabela: duas entregas do mesmo pedido ao mesmo tempo podem estourar o índice composto antes de chegar ao árbitro. Em concorrência maior aparece também `40P01` (deadlock entre inserções especulativas das mesmas chaves) |
| Reprodução | Probe com transação real: 200 rodadas × 8 entregas simultâneas → **6–7 falhas**, todas com o pedido já gravado pela entrega vencedora |
| Correção | `runInTransactionComCorrida` em `modules/connectors/ingestion/sales.service.ts`: retentativa CURTA (até 3 tentativas, espera crescente de 5 ms) apenas quando o erro é a corrida conhecida — `23505` nos três índices de idempotência de `sales`, `40001` ou `40P01`. Nenhum dos três grava nada, então repetir é seguro; fora desse conjunto o erro sobe intacto |
| Prova | Probe: **0 falhas em 200 rodadas** (era 6–7). Teste de regressão novo `server/test/pg/commerce-reentrega-concorrente.test.ts` (40 rodadas × 8 entregas): **falha sem a correção** e passa com ela; `pg-p0-commerce-tenant`, `pg-golive03-marketplace-venda` e `bi-faturamento-e2e` seguem verdes |
| O que **não** mudou | Nenhum DDL, nenhum índice, nenhum contrato público: a chave de idempotência e a semântica do upsert continuam as mesmas. A retentativa não esconde erro de negócio |
| Severidade residual | Nenhuma. Era um defeito intermitente de produção (webhook reentregue podia receber 500), agora reproduzível e protegido por teste |

---

## 3. Auditoria por domínio (o que foi verificado)

| Domínio | O que foi verificado | Resultado |
|---|---|---|
| **Tenancy** | `empresa_id` em 96/116 tabelas; 83/101 recursos com escopo; ausência de query sem recorte nos fluxos auditados; BI com validação de concessão; anexos herdam tenant do pai; webhooks resolvem empresa pelo conector | **SEM P0.** 20 tabelas sem `empresa_id` justificadas (catálogo global, escopo derivado, infraestrutura) |
| **Prisma × SQL** | 11 modelos × tabelas reais; nenhuma tabela exclusiva do Prisma; dual-track documentado | **CORRIGIDO** — comentários "single-company" removidos (GAP-P2-07 fechado) |
| **CRM 3.0** | 4 recursos com tenant/RBAC/CHECK; motivo de perda obrigatório; conversão transacional | **CONSOLIDADO** — conversão + regras de funil implementadas e testadas |
| **Comercial / representantes / territórios / metas / comissões** | `representantes`, `equipes_comerciais`, `representante_hierarquia`, `territorios`, `representante_territorio`, `representante_cliente`, `metas`, `regras_comissao`, `planos_comissao`, `comissoes_apuradas`, `comissoes_eventos`, `venda_atribuicao` | **SEM DUPLICIDADE** — CRM não criou `crm_representantes`/`crm_metas`/etc. |
| **Vendas × `sales`** | Projeção `INSERT … ON CONFLICT`, cancelamento, remoção de órfãos, exclusão de venda de marketplace (`pedido_externo_id`), margem na mesma transação | **IDEMPOTENTE** — sem segunda fonte de verdade |
| **Estoque** | `movimentacoes` (evento) × `estoques` (saldo); unicidade de célula por empresa/local; inventário com snapshot; transferência só por movimentação | **SEM P0.** Transferência sem documento próprio = P2 |
| **Compras** | cotação → compra → recebimento → estoque → financeiro; custo canônico (média ponderada); de-para de fornecedor; contas a pagar | **SEM P0.** Homologação de fornecedor = P2 |
| **Produção** | OP → apontamento → conclusão → entrada de estoque; estorno/reabertura com histórico preservado; idempotência | **SEM P0.** MRP/capacidade/sequenciamento = P2 |
| **Financeiro** | lançamentos/parcelas/baixas, contas, transferências, gateway idempotente, extrato/conciliação, CNAB, comissões | **SEM P0.** BI/dashboards não são fonte de verdade |
| **Fiscal** | regras fiscais por empresa, NCM, documentos, inutilização, eventos, provider extensível | **SEM P0.** SPED/obrigações acessórias ausentes = P2 |
| **RBAC** | cadeia UI → rota → recurso → serviço; 27 recursos restritos; paridade menu × API; `politicas_comerciais`, `listas_preco`, `envios` revalidados; operador não exclui | **SEM P0** — `audit:menu` sem erros |
| **Auditoria** | entradas com `empresa_id` obrigatório; cadeia de hashes; auditoria dentro da transação do fato | **SEM P0** |
| **Performance** | índices das consultas quentes do CRM; projeção de vendas em lote; listagens paginadas no servidor | **ÍNDICES ADICIONADOS** (0050). Nenhum N+1 evidente nos fluxos auditados |

---

## 4. Fechados nesta execução

| ID | Item | Evidência |
|---|---|---|
| **GAP-P1-06** | Reentrega simultânea do mesmo pedido retornava `23505`/`40P01` na ingestão | `runInTransactionComCorrida` + `server/test/pg/commerce-reentrega-concorrente.test.ts` (falha sem a correção, passa com ela) |
| **GAP-P1-01** | Gates de PostgreSQL sem execução real | PG 16.14 real: `smoke:pg` 327/327 (naquela rodada); `test:pg` 277 pass (1 falha só por `psql` ausente no sandbox); CI run **40578401850** em `f3bf3f8` verde nos dois jobs (`testes-postgres` e `verificar`, este com `npx prisma validate`) |
| **GAP-P1-02** | 22 recursos multiempresa sem prova nominal de isolamento | `server/test/multiempresa-nominal.test.ts` (155) + `server/test/pg/multiempresa-nominal-http.test.ts` (13); `TENANT_SEM_TESTE` 22 → 0 |
| **GAP-P1-03** | Funil sem elo Lead → Oportunidade (não havia endpoint nem ação de tela) | `server/src/crm.ts` + rota + ação na lista + 10 testes de servidor + 6 de tela + 10 verificações HTTP |
| **GAP-P1-04** | Estágio/status do funil sem coerência (fechada mudava de etapa; motivo de perda órfão; data de fechamento não derivada) | `normalizarOportunidadeCrm` em `services.ts` + testes |
| **GAP-P1-05** | Inventário arquitetural inexistente como comando (números digitados à mão em docs) | `npm run architecture:audit` + JSON + gate de CI |
| **GAP-P2-01** | Consultas quentes do CRM sem índice (`origem` do lead; `lead_id` + empresa na conversão) | `db/migrations/0050_crm_funil_indices.sql` |
| **GAP-P2-07** | Prisma documentava ERP "single-company" e tenancy por usuário | Cabeçalho de `prisma/schema.prisma` reescrito com o boundary SQL × Prisma |

---

## 5. Gaps P2 (abertos)

| ID | Domínio | Gap | Impacto hoje | Fechamento sugerido |
|---|---|---|---|---|
| ~~GAP-P2-02~~ | CRM | ~~Estágios do funil hard-coded~~ | **FECHADO na evolução 3.0 e COMPLETADO na correção (0057)** — a 0051 criou `crm_funis`/`crm_etapas`, mas a oportunidade ainda estava presa ao CHECK de vocabulário da 0049: cadastro configurável, **uso** não. A 0057 acrescenta `crm_oportunidades.etapa_id` (FK composta por empresa), remove o CHECK de vocabulário e passa a validar pelo cadastro | Evidência: `server/test/crm-funil-configuravel.test.ts` (12 casos) + `crm-3-0-evolucao.test.ts`; ver `docs/ERP-3.0-CRM-FUNIL-CONFIGURAVEL.md` |
| ~~GAP-P2-03~~ | CRM | ~~Histórico de estágio só na auditoria~~ | **FECHADO** — `crm_oportunidade_estagio_historico` (0051) com de/para, autor, motivo e quando; `GET /api/crm/oportunidades/:id/historico` | Evidência: `server/test/crm-3-0.test.ts` |
| GAP-P2-04 | CRM | Integridade cross-tenant no **banco** para `crm_*` é só por FK simples | API garante (404); SQL manual poderia cruzar empresas | Índices `UNIQUE (empresa_id, id)` + FKs compostas, no padrão E4.2 (`uq_e42_*`) |
| ~~GAP-P2-05~~ | CRM | ~~Origem sem campanha/UTM rastreável~~ | **FECHADO** — `crm_origens`, `crm_campanhas`, `origem_id`/`campanha_id`/`utm_source|medium|campaign|content|term` (0051). O texto livre legado foi **mantido** | Evidência: `server/test/crm-3-0.test.ts` |
| ~~GAP-P2-06~~ | CRM | ~~Sem lembrete de atividade~~ | **FECHADO (lembrete)** — `data_hora`, `responsavel_id`, `prioridade`, `lembrete_em` e visões hoje/atrasadas/próximas em `/crm/agenda`. **Notificação push/e-mail continua aberta** (P2, §8.3) | Evidência: `crm-agenda` + `server/test/crm-3-0.test.ts` |
| ~~GAP-P2-08~~ | Estoque | ~~Transferência sem documento~~ | **FECHADO** — `estoque_transferencias` + itens + eventos (0052), estados `solicitada→aprovada→em_transito→recebida`/`cancelada`; saldo só muda por `movimentacoes` | Evidência: `/estoque/transferencias` + `server/test/tenant-isolamento-3-0.test.ts` |
| ~~GAP-P2-09~~ | Compras | ~~Sem homologação de fornecedor~~ | **FECHADO** — status/categoria/documentos/validade/avaliação/responsável no próprio fornecedor (0053), máquina de estados + guard 409 + score explicável | Evidência: `server/test/compras-homologacao.test.ts` (11) + `/compras/fornecedores` |
| ~~GAP-P2-10~~ | Produção | ~~Sem MRP/capacidade~~ | **FECHADO (capacidade + MRP de PLANEJAMENTO/NECESSIDADE)** — `producao_recursos` (0054), ocupação/gargalo e MRP a partir de demanda, **disponível** (físico − reservado/empenhado/bloqueado), mínimo como déficit, OPs abertas pelo que falta produzir, BOM com perda e compras abertas por (pedido − recebido). A resposta declara `calculo.tipo = mrp_planejamento_necessidade` e lista o que **não** cobre. **MRP industrial completo e sequenciamento não foram feitos** (§9.2) | Evidência: `server/test/producao-capacidade-mrp.test.ts` (14) |
| GAP-P2-11 | Fiscal | Obrigações acessórias **sem geração de arquivo** | **PARCIAL** — calendário, prazos, status derivado e entrega com protocolo/arquivo já existem (0055); **o layout do SPED/EFD não foi implementado** (ver §8.3) | Exportações SPED com layout validado contra o manual do órgão |

---

## 6. Gaps P3

| ID | Domínio | Gap |
|---|---|---|
| ~~GAP-P3-01~~ | CRM | ~~Lead scoring / previsão de fechamento~~ — **FECHADO**: score por regras explicáveis com `score_motivo` gravado + forecast ponderado pela probabilidade da etapa |
| ~~GAP-P3-02~~ | CRM | ~~Painel de conversão por estágio~~ — **FECHADO**: `/crm/painel` sobre o histórico de estágio (0051) |
| GAP-P3-03 | Commerce/Creators | 8 módulos `planned` (produtos/pedidos/trends/delivery, creators, matches, outreach, campanhas) |

---

## 7. O que **não** foi feito (e por quê)

| Tentação | Decisão | Motivo |
|---|---|---|
| Criar `crm_equipes`, `crm_metas`, `crm_comissoes` | **Não** | Duplicaria domínios oficiais já existentes (`equipes_comerciais`, `metas`, `planos_comissao`) |
| Modelos Prisma para CRM/estoque/financeiro | **Não** | Prisma é bounded context do commerce; o ERP é SQL-first |
| Parametrizar o funil nesta entrega | **Não** | Aumentaria risco sem fechar P0/P1; registrado como P2 |
| Otimizações especulativas (cache, GIN/trgm) | **Não** | Sem evidência de plano ruim; índices só nas consultas quentes reais |
| Unificar `vendas` e `sales` | **Não** | Arquitetura é operacional + read model; unificar criaria segunda fonte de verdade |
| Declarar "compliance fiscal completo" | **Não** | NF-e/NFC-e existem; SPED e obrigações acessórias **não** — registrado como P2 |

---

## 8. Evolução ERP 3.0 (migrations 0051..0056)

> Rodada *MASTER FINAL HARDENING + ERP EVOLUTION*. Baseline de comparação:
> **`main`**. Tudo abaixo executado e verificado; nada foi declarado pronto por
> inspeção.

### 8.1 Fechados na evolução

| ID | Domínio | Evidência executada |
|---|---|---|
| GAP-P2-02 | CRM | `crm_funis` + `crm_etapas` (0051); `server/test/crm-3-0.test.ts` |
| GAP-P2-03 | CRM | `crm_oportunidade_estagio_historico` + rota de histórico |
| GAP-P2-05 | CRM | `crm_origens`/`crm_campanhas`/UTM sem remover o texto livre |
| GAP-P2-06 | CRM | Lembretes e visões hoje/atrasadas/próximas (`/crm/agenda`) |
| GAP-P2-08 | Estoque | Documento de transferência com estados e itens (0052) |
| GAP-P2-09 | Compras | Homologação no cadastro do fornecedor (0053), com guard 409 |
| GAP-P2-10 | Produção | Recursos, capacidade, gargalo e MRP de leitura (0054) |
| GAP-P3-01 | CRM | Score explicável com motivo gravado |
| GAP-P3-02 | CRM | Painel de conversão por estágio |
| — (novo, P1 na rodada) | UX | **Zero modal**: `npm run audit:ux` + `client/src/test/zero-modal.test.ts` |
| — (novo, P1 na rodada) | Arquitetura | Métricas SQL (`tabela possui empresa_id`) e Prisma (`modelo tem empresaId`) separadas no `architecture:audit` |
| — (novo, P1 na rodada) | Documentação | `docs/ERP-3.0-MODAL-AUDIT.md`, `docs/ERP-3.0-DUPLICITY-AUDIT.md`, `docs/ERP-3.0-MASTER-DATA-AUDIT.md` |

### 8.2 Gaps que a evolução **fechou parcialmente** (sem fingir conclusão)

| Item | O que existe | O que falta |
|---|---|---|
| Fiscal (obrigações acessórias) | Calendário por competência, vencimento calculado, status derivado, entrega com protocolo/arquivo/validação | Geração e validação de arquivo no layout oficial (SPED/EFD). **Não** foi inventada nenhuma regra tributária |
| Financeiro contábil | Plano de contas, centro de custo, natureza, documento de origem, débito/crédito, competência, período, balancete com `sem_classificacao` | Escrituração fiscal/contábil completa, integração com contador, importação de plano de contas |
| CRM lembretes | Registro, prioridade, responsável, visões de atraso | Notificação ativa (push/e-mail) disparada por `scheduled.ts` |
| Produção planejamento | Capacidade, ocupação, gargalo, MRP de necessidade | Sequenciamento/otimização de fila e calendário de feriados |

### 8.3 Gaps abertos a partir desta evolução

| ID | Nível | Domínio | Gap | Por que não foi feito agora | Risco/dependência |
|---|---|---|---|---|---|
| GAP-P2-12 | P2 | Fiscal | Sem exportação SPED/EFD (ICMS/IPI, contribuições, Reinf) | Exige layout oficial versionado e validação contra manual; implementar "meio SPED" geraria arquivo rejeitado | Depende de contador/contabilidade definir o escopo |
| GAP-P2-13 | P2 | Financeiro | Plano de contas sem importação em massa | Formato (CSV × SPED) precisa ser acordado; hoje é cadastro manual | 200+ contas digitadas à mão |
| GAP-P2-14 | P2 | CRM | Lembrete sem notificação ativa | Depende do canal já existente (`scheduled.ts` + notificações) ser parametrizado por usuário | Follow-up depende de abrir a tela |
| GAP-P2-15 | P2 | Produção | Sem sequenciamento nem calendário de feriados | Capacidade atual considera dia útil fixo (seg–sex) | Ocupação/gargalo ficam otimistas em semanas com feriado |
| GAP-P2-16 | P2 | Estoque | Sem contagem cíclica automatizada (inventário rotativo por curva) | Inventário com contagem/divergência/aprovação/ajuste existe; gerar a pauta automaticamente é decisão de operação | Retrabalho de contagem |
| GAP-P2-17 | P2 | Infraestrutura de teste | `test:pg`, `smoke:pg`, `db:validate` **BLOQUEADOS** neste sandbox | Sem servidor PostgreSQL e sem cliente `psql`; `prisma validate` baixa binário fora da allowlist de rede | Evidência de PG depende do CI (jobs `testes-postgres` e `verificar`) |
| GAP-P3-04 | P3 | Master data | `insumos.unidade` é texto livre | Catálogo de unidades exigiria migração de dados | Padronização de compras |
| GAP-P3-05 | P3 | Estoque | Estoque de terceiros (facção) sem endereço próprio completo | `locais.tipo = faccao` existe e o saldo é rastreado por local; falta o contrato de posse por terceiro | Só relevante se houver estoque de terceiro em escala |
| GAP-P3-06 | P3 | UX | `CatalogoPublico` mantém lightbox/carrinho sobrepostos | Ambiente público de compra do cliente final, fora do ERP — decisão de produto | Nenhum para o ERP |

### 8.4 O que esta evolução **não** fez (e por quê)

| Tentação | Decisão | Motivo |
|---|---|---|
| Criar um segundo financeiro/contabilidade paralela | **Não** | Um único livro-caixa; balancete é leitura dele |
| Inventar alíquotas, CST ou layout de SPED | **Não** | Regra tributária sem base legal é pior que ausência: fica em `regras_fiscais`/`impostos_ncm`, cadastrada pelo contador |
| Gerar pedido de compra automático pelo MRP | **Não** | Sem aprovação humana violaria alçada; MRP é leitura |
| Criar "fornecedor homologado" como segundo cadastro | **Não** | Duplicidade de master data; homologação é processo sobre o cadastro existente |
| Gravar `disponível` como coluna | **Não** | Saldo derivado gravado é fonte clássica de divergência |
| Unificar `vendas` e `sales` | **Não** | Proibido pelo escopo e destruiria rastreabilidade por canal |
| Remover tabelas "legadas" | **Não** | Nenhuma prova de duplicidade real (`docs/ERP-3.0-DUPLICITY-AUDIT.md`: 0 duplicidades reais) |

---

## 9. Correção final do PR #92 (migration 0057)

O arquiteto apontou **três defeitos** no que a rodada anterior declarou pronto.
Nenhum deles era cosmético: dois eram "declarado, mas não era" e um era gate
insuficiente. Esta seção registra o estado **real** depois da correção.

### 9.1 CRM — etapa configurável (antes: declarada e não funcional)

| Item | Estado anterior | Estado agora |
|---|---|---|
| Etapa da oportunidade | presa ao CHECK de vocabulário da 0049 | `etapa_id` → `crm_etapas` (FK composta por empresa) |
| Autoridade | constante `ETAPAS_CRM` | cadastro da empresa (tenant + funil + ativo) |
| Etapa nova usável | **não** | **sim** (`Demonstração`, `Aprovação Jurídica` cobertas por teste) |
| Isolamento A×B | por serviço | serviço **+ banco** (FK `(empresa_id, etapa_id)`) |
| Transação da transição | parcial | valida + atualiza + histórico em **uma** transação, rollback provado |
| Probabilidade | `PROBABILIDADE_PADRAO` | probabilidade **da etapa** (fallback só legado) |
| UI | lista fixa em `options` | `optionsFrom` + `refreshMeta()` após editar cadastro |

Risco residual: **P2** — empresas legadas sem funil cadastrado continuam no
caminho textual (`etapa_id` nulo). É compatibilidade deliberada, não bug; o
único jeito de sair dela é cadastrar o funil (`crm-funis`), e o painel mostra a
etapa com `origem: 'compatibilidade'`.

### 9.2 MRP — delimitação explícita (antes: "MRP" sem escopo)

O cálculo era de planejamento/necessidade, mas o nome e a documentação deixavam
entender MRP industrial. Agora:

* a resposta traz `calculo: { tipo: 'mrp_planejamento_necessidade', coberto[],
  nao_coberto[], cria_pedido_de_compra: false, horizonte }`;
* **nada** de pedido de compra é criado (verificado por contagem invariante);
* dupla contagem fechada e provada: reserva ativa deduzida do físico, OP aberta
  pelo que falta produzir, compra aberta por (pedido − recebido), mínimo apenas
  como déficit (`crm`/`producaoCapacidade.ts` §"REGRAS ANTI-DUPLA-CONTAGEM");
* gaps futuros declarados: lead time, lote mínimo/econômico, calendário,
  capacidade finita, ordens planejadas, consumo real por OP, reservas de
  material por OP, pegging/datas de necessidade, horizonte, planejamento por
  componente (BOM multinível).

### 9.3 UX — gate ZERO MODAL objetivo (antes: exceções no código, assinaturas limitadas)

* baseline versionado em **`docs/ERP-3.0-UX-BASELINE.json`** — o gate **falha**
  em `baseline + qualquer ocorrência nova` (arquivo novo, contagem por arquivo
  acima do declarado ou **total** acima do declarado);
* assinaturas ampliadas: `role="dialog"`, `role="alertdialog"`,
  `aria-modal="true"`, `fixed inset-0` (e ordem invertida / `inset-x-0` +
  `inset-y-0`), `<dialog>`, `showModal()`, componentes
  `Modal/Dialog/Drawer/Sheet/...`, `createPortal`;
* exports proibidos no design system ampliados (`AlertDialog`, `ModalRoot`,
  `DialogContent`, `Overlay`, `Backdrop` etc.);
* exceção exige **categoria permitida** (navegação global, menu mobile,
  infraestrutura, portal público, catálogo público), **motivo com conteúdo** e
  contagem exata — e o gate **recusa** exceção em caminho de cadastro/edição/
  detalhe/formulário;
* comentário ou texto que **menciona** modal não é violação (comentários são
  removidos antes da varredura);
* prova por teste: `client/src/test/zero-modal-baseline.test.ts` (9 casos com
  fixtures temporárias).

### 9.4 Gaps desta correção

| ID | Nível | Domínio | Gap | Por que não foi feito | Risco |
|---|---|---|---|---|---|
| GAP-P2-18 | P2 | CRM | Reordenação/duplicação de funil na UI (arrastar etapas) não existe; `ordem` é campo numérico | Reordenar é UX nova, não correção; o campo já permite | Pequeno — operação edita `ordem` |
| GAP-P2-19 | P2 | CRM | Etapa não é "congelada" por versão: renomear `nome` de etapa antiga muda o rótulo em relatórios históricos | Histórico grava a **chave** (`estagio_novo`), que é estável; o rótulo é resolvido no cadastro atual | Baixo — relatório mostra `nome` atual |
| GAP-P2-20 | P2 | CRM | `crm_etapas.chave` de linha legada não é revalidada (`CHECK ... NOT VALID`) | Validar exigiria reescrever dados antigos (destrutivo) | Baixo — `NOT VALID` impede linha nova inválida |
| GAP-P3-07 | P3 | Produção | MRP não tem unidade de medida por componente nem conversão | Depende de `insumos.unidade` virar catálogo (GAP-P3-04) | Baixo |

---

## 10. Rodada *PR #95 — AUDITORIA INTEGRAL E HARDENING FINAL* (migration 0063..0067)

**Branch:** `arena/b87f2f6e-brobond-erp` · **Baseline:** `main` (`6da5aa4`) · **Data:** 2026-10-28
**Relatório completo:** [`docs/RELATORIO-PR95-AUDITORIA-INTEGRAL.md`](RELATORIO-PR95-AUDITORIA-INTEGRAL.md)

### 10.1 Resumo desta rodada

| Nível | Abertos | Fechados nesta execução |
|---|---:|---:|
| **P0** | **0** | 0 (auditado — nenhum encontrado) |
| **P1** | **0** | 3 |
| **P2** | **7** | 4 |
| **P3** | **5** | 1 |

### 10.2 Gaps corrigidos (P1)

| ID | Nível | Domínio | Gap | Como foi fechado |
|---|---|---|---|---|
| GAP-P1-21 | P1 | Inventário | `Contagem Cíclica ABC` existia no backend (`/api/inventarios/ciclicas`) mas **não tinha entrada no menu** — invisível no ERP | Módulo próprio `contagem-ciclica-abc` (`Inventário` → `Contagem Cíclica ABC`), rota `/contagem-ciclica-abc`, página `ContagemCiclicaPage`, `ModulePage` rastreado, testes |
| GAP-P1-22 | P1 | UX/Menu | Rota `/ordens` tinha rótulo `Cadeias de Fabricação` — incoerente com o módulo `ordens` e `Ordens de Produção` | Rótulo passa a `Ordens de Produção` (rota/recurso/backend/fluxos inalterados); palavra-chave `cadeias de fabricacao` mantida |
| GAP-P1-23 | P1 | Compras | `Nova cotação` era **criada dentro de um `PainelInline`** na listagem — violava LISTA → PÁGINA e o P2-01 | Página própria `/cotacoes-compra/novo` (`CotacoesCompraFormPage`); botão navega; edição em `/cotacoes-compra/:id`; painel de criação removido |

### 10.3 Mecanismo de auditoria de capacidades (novo)

`docs/ERP-3.0-CAPACITIES.json` (134 capacidades) + `scripts/capacidades-audit.ts` + `scripts/auditar-menu.ts` §8.

Regra aplicada (cada capacidade é **CAPACIDADE → API → RECURSO → TABELA → PÁGINA → ROTA → MENU → RBAC → TENANCY → TESTE**):

| Regra | Quando falha |
|---|---|
| `CAPACIDADE_SEM_MENU` | capacidade operacional declarada sem entrada na árvore de menu |
| `CAPACIDADE_ROTA_DIFERENTE` / `CAPACIDADE_RBAC_DIFERENTE` | rota/RBAC da capacidade diverge do módulo |
| `ROTA_SEM_PAGINA` | rota sem página válida (PAGES_ESPECIAIS, módulo com rota direta no App.tsx, conector, branch do ModulePage ou módulo com resource) |
| `INFRA_NO_MENU` | infra/CSI aparece no menu |
| `CAPACIDADE_SEM_JUSTIFICATIVA` | capacidade sem `justificativa` |
| `CAPACIDADE_RECURSO_INVALIDO` / `CAPACIDADE_TABELA_INVALIDA` | resource/tabela declarada não existe |
| `CAPACIDADE_SEM_TESTE` (AVISO) | capability sem teste |
| `RECURSO_SEM_DONO` | resource operacional sem módulo que o dono (ou `recursos_sem_dono_permitido`) |
| `PLANNED_OBSOLETO` | módulo `planned` com `resource` (backend funcional) |

Prova: `server/test/capacidades-audit.test.ts` (6 casos — cada regra acima dispara deliberadamente).

### 10.4 PainelInline (~57 ocorrências em 24 arquivos) — classificação

Ver detalhe e tabela completa em [`docs/RELATORIO-PR95-AUDITORIA-INTEGRAL.md`](RELATORIO-PR95-AUDITORIA-INTEGRAL.md) §4.

| Classe | Contagem | Tratamento |
|---|---:|---|
| Bloco auxiliar legítimo (leitura, impressão, diagnóstico, segredo único, ajuda) | 25 | manter |
| Child-flow do detalhe de documento (o documento já é uma página própria) | 21 | manter |
| **Fluxo de módulo em painel** (criação/edição de entidade na listagem) | 12 | **Cotações de Compra convertida**; as demais registradas como residual P2 |

### 10.5 Gaps abertos após a rodada

| ID | Nível | Domínio | Gap | Status |
|---|---|---|---|---|
| GAP-P2-21 | P2 | Ficha | `CustoPage` cria/edita a ficha técnica em `PainelInline` | **encerrado (Fase 9.3)** — página `/custo/nova` |
| GAP-P2-22 | P2 | Devoluções | `Solicitar devolução` na listagem é um `PainelInline` | **encerrado (Fase 9.3)** — página `/devolucoes/nova` |
| GAP-P2-23 | P2 | Empresas | cadastro/edição de empresa em `PainelInline` | **encerrado (Fase 9.3)** — página `/empresas/:id/editar` |
| GAP-P2-24 | P2 | NCM | cadastro/edição de alíquota por NCM em `PainelInline` | **encerrado (Fase 9.3)** — página `/ncm/novo` e `/ncm/:id/editar` |
| GAP-P2-25 | P2 | Webhooks | cadastro/edição de webhook em `PainelInline` | **encerrado (Fase 9.3)** — página `/webhooks/novo` e `/webhooks/:id/editar` |
| GAP-P2-26 | P2 | Inventário | `Lançar movimentação` na grade é filho do detalhe (grade é a página) | **mantido — child-flow** (não é defeito) |
| GAP-P2-27 | P2 | Compras | `RecebimentoCompraModal` é um painel de transação na compra | **encerrado (Fase 9.3)** — página `/compras/:id/receber` |
| GAP-P3-08 | P3 | Importação | `ImportModal` é um painel de carga de dados | **encerrado (Fase 9.3)** — página `/importar/:tipo` |
| GAP-P3-09 | P3 | Impressão | agentes/terminais têm formulário em painel no `/config/impressao` | **encerrado (Fase 9.3)** — páginas dedicadas de terminal/agente |
| GAP-P3-10 | P3 | PDV | caixa/movimentação/scanner vivem no PDV (balcão) | **mantido** — fluxo de balcão (não é defeito) |

### 10.6 Evidências

* `npm run audit:menu` — **OK** (106 módulos, 134 capacidades; 1 AVISO `feriados`)
* `npm run audit:ux` — **OK** (zero sobreposição nova; 6 exceções declaradas)
* `npm run architecture:audit` — **OK** (10 AVISO de tabela sem resource — por endpoint próprio)
* `npm test` — server **1399 pass / 0 fail** · client **880 pass / 0 fail**
* `npm run build` / `lint` / `typecheck` — ver relatório §5
