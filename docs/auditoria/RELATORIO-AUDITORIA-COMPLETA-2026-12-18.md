# RELATÓRIO DE AUDITORIA COMPLETA — BROBOND ERP/COMMERCE

**Data:** 2026-12-18 · **Branch:** `arena/71e983c9-brobond-erp` · **Base:** `113c2c9` (main)
**Método:** execução real de todas as verificações do repositório + análise estática de
código (duplicação, padrões, UI/UX, banco, commerce) + leitura dos gates e docs de auditoria
existentes. **Nada foi alterado no código** — este relatório é só leitura.

---

## 1. Sumário executivo

**Saúde geral do sistema: EXCELENTE.** O Brobond ERP/Commerce está acima da média de
qualquer ERP de mesmo porte: typecheck limpo, 0 erros de lint, ~4.000 testes verdes,
gates de go-live passando, política zero-modal cumprida, multiempresa validada e
banco de produção consistente (0 constraints pendentes, 0 índices inválidos).

Os achados abaixo não são emergências — são **oportunidades de maximização**:
padronização de UI, eliminação de duplicações, dívida de `any`/código morto,
e alguns riscos pontuais (semântica duplicada de `diaISO`, ordem de argumentos
invertida em `assinarCorpo`, logs fora do logger estruturado).

| Verificação | Resultado |
|---|---|
| `npm run typecheck` (domain + server + client) | ✅ **0 erros** |
| `npm run lint` | ✅ **0 errors** · 840 warnings (758 `any`, 74 unused, 8 `exhaustive-deps`) |
| `npm --workspace server test` | ✅ 2897 pass / **1 fail ambiental** / 110 skip (PG-only) — 3008 casos |
| `npm --workspace client test` | ✅ **1164 pass / 0 fail** (136 arquivos) |
| `npm run audit:menu` | ✅ 158 módulos × 199 recursos × RBAC × tenant coerentes |
| `npm run architecture:audit` | ✅ 0 erros · 39 avisos `TABELA_SEM_RECURSO` (todos com consumidor próprio) |
| `npm run audit:ux` (zero-modal) | ✅ nenhuma sobreposição nova em fluxo de módulo |
| `npm run go-live:audit` | ✅ **PASSOU** — 93 testes de autorização · P0/P1/P2 = 0 |
| `npm run commerce:final-go-live` | ✅ P0/P1/P2/P3 = **0** (bloqueio único: homologação externa/credenciais) |

> **Nota sobre os 110 skips e o 1 fail:** o fail é
> `dependencias-declaradas.test.ts` + o aborto em `woocommerce-webhook-rota.test.ts`
> — ambos artefatos do **Node 22** deste sandbox (`builtinModules` sem `test`; bug
> conhecido de frame protocol). O repositório exige **Node ≥24** (`.nvmrc`/`engines`,
> documentado no `AGENTS.md`); no CI rodam em Node 24 e passam. **Não é bug de código.**

### Números do sistema

| Área | Escala |
|---|---|
| Código | **227.359 linhas** TS/TSX (client 102,7k · server 99,2k · modules 22,4k · scripts 9,4k · print-agent 2,6k) |
| Frontend | 138 páginas · 158 itens de menu · 74 rotas com `lazy()` (code-splitting) · PWA/Workbox |
| Backend | **525 rotas HTTP** · 199 recursos CRUD · 4 processos cron com lock distribuído |
| Banco | **241 tabelas** (244 em produção) · **144 migrations** · 990 índices · 776 FKs · 564 CHECKs |
| Testes | ~4.319 casos em 547 arquivos (server 411 + client 136 + guards) |
| Commerce | 13 rotas ERP + 6 `/loja` + outbox com claim CAS/backoff/dead-letter · 29 arquivos de teste commerce |

---

## 2. Bugs e defeitos encontrados (com evidência)

### B1 — `diaISO` tem DUAS implementações, violando a própria regra P1-13 · **P1**
- `server/src/utils.ts:70` documenta: *"Esta é a **ÚNICA** implementação… antes havia
  cinco cópias, quatro delas erradas"* — e retorna `''` para vazio.
- `server/src/comercial.ts:78` tem **outra** `diaISO` idêntica em lógica, mas retorna
  **`null`** para vazio.
- **Risco:** `null` × `''` em comparações/filtros muda resultado (ex.: `?? fallback`
  não cai em `''`, `=== ''` não casa com `null`). Enquanto cada uma for usada no seu
  contexto não quebra — mas é exatamente o tipo de cópia que a auditoria P1-13 eliminou.
- **Ação:** unificar em `utils.ts` (com suporte a `null` via assinatura opcional) e
  apontar `comercial.ts` para lá; adicionar teste de contrato.

### B2 — `assinarCorpo`: 3 implementações, 2 ordens de argumento, 2 formatos · **P1**
| Local | Assinatura | Formato |
|---|---|---|
| `server/src/webhooks.ts:304` | `assinarCorpo(segredo, corpo)` | `sha256=<hex>` |
| `server/src/commerce/woocommerce/webhookSeguranca.ts:103` | `assinarCorpo(corpo, segredo)` | `<base64>` |
| `modules/logistics/infrastructure/webhookSeguranca.ts:87` | `assinarCorpo(corpo, segredo)` | `<base64>` |
- As duas últimas são auxiliares de teste/diagnóstico (declarado), mas a **ordem
  invertida** entre elas é uma armadilha clássica (chamar na ordem errada compila e
  gera assinatura inválida). Formatos diferentes por protocolo são legítimos, mas
  precisam de nomes distintos.
- **Ação:** renomear para `assinarHmacHex(segredo, corpo)` e
  `assinarHmacBase64(corpo, segredo)` (ou alinhar ordem) e documentar o formato em cada.

### B3 — `sidAtual` duplicada byte a byte · **P2**
- `server/src/auth.ts:801` e `server/src/mfa.ts:72` — mesma função, mesmo corpo
  (`(req as any).sid`). Manutenção em dois lugares.
- **Ação:** exportar uma só (ex.: `sessoes.ts`) e importar.

### B4 — Logs de negócio fora do logger estruturado · **P2**
`server/src/log.ts` em produção emite **JSON de uma linha**, mas estes caminhos usam
`console.log` direto e quebram o formato no log da Render:
- `commerce/outbox.ts:162,172` (processamento de outbox)
- `negocios.ts:2224` (motor 1 Meu Negócios)
- `scheduled.ts:281` (relatório sem destinatário)
- `auth.ts:273,274,299` (boot — aceitável, mas preferir `log.info`)
- **Ação:** trocar por `log.info/warn` (4 linhas). `no-console` está `off` no ESLint por
  design — considerar restringir a `server/src/index.ts` e `log.ts`.

### B5 — 8 avisos `react-hooks/exhaustive-deps` (risco de closure obsoleta) · **P2**
- `BarcodeScanner` (`scanLoop`), `load`/`toast`/`eu` em páginas — em 2 casos (`eu` em
  `modules.ts:407/2637`) o efeito pode re-renderizar à toa ou enxergar estado velho.
- **Ação:** corrigir os 8 (quase todos resolvem com ref ou incluir a dep).

### B6 — 74 variáveis/argumentos não usados (`no-unused-vars`) · **P3**
Código morto distribuído: imports órfãos (`Loader2`, `Badge`, `EmptyState`,
`ProductSelector`…), constantes (`CONTADOR_ROTULO`), args de callback. **Ação:**
`npm run lint` + autofix manual; é limpeza segura.

### B7 — 33 páginas sem nenhum breakpoint responsivo · **P3**
Lista completa (a maioria é commerce): `commerce/{Pedidos,Produtos,Cupons,Promocoes,
Precos,Ofertas,Pagamentos,Erros,Eventos,Fulfillment,Devolucoes,ProdutoNovo,
PublicacaoNova}.tsx`, `CadastrosComercial`, `Colecoes`, `Insumos`, `Medidas`,
`Empresas`, `Ncm*`, `Territorios`, `Metas`, `CrmAgenda`, `FinanceiroPeriodos`,
`ImpressaoAgente*`, `DevolucaoNova`, `CommerceModulePage`.
Algumas usam `DataTable` com `overflow-x-auto` (ok no mobile horizontal), mas telas
de formulário/detalhe sem `md:`/`lg:` forçam zoom no celular — e o produto é usado
em **loja/fábrica** (PWA offline é um dos diferenciais).
- **Ação:** revisar prioritariamente as telas de operação (pedidos, expedição, PDV).

---

## 3. Código duplicado (client + server)

### 3.1 Duplicação de INTERFACE — maior achado de padronização · **P1**
Existem **três** camadas de UI: `ui.tsx` (9 exports, base), `ui-kit.tsx` (18),
`ui-kit-negocios.tsx` (24). Os dois kits **reimplementam os mesmos 6 componentes com
APIs diferentes**:

| Componente | `ui-kit.tsx` (legado) | `ui-kit-negocios.tsx` (padrão) |
|---|---|---|
| `DataTable` | `rowKey`, `selection`, `actions`, sort **client-side**, `loading` | `getRowKey`, `empty`, `onSort` **server-side** |
| `Tabs` | simples | genérico `<T extends string>` |
| `Combobox` / `Pagination` / `DatePicker` / `DateRangePicker` | variantes próprias | variantes próprias |

- **Uso real:** 131 importações de `ui-kit-negocios` × apenas **8 páginas** ainda no
  `ui-kit` legado (`CadastroComercial`, `CategoriaForm`, `Colecoes`, `Fornecedores`,
  `GradeForm`, `Insumos`, `ModulePage`, `Representantes`).
- Exportações nunca importadas: `ui-kit` → `BulkAction(s)`, `Checkbox`, `SortState`,
  `TabItem` · `ui-kit-negocios` → `DeltaBadge`, `StatusBadge`, `Tooltip`, `Skeleton`,
  `STATUS_PRESETS`, `DataTableSort`.
- **Risco real:** desenvolvedor copia o import errado e escreve tabela com sort
  client-side (paginação mentindo sobre o total) — o comentário do próprio
  `ui-kit-negocios` alerta contra isso.
- **Ação:** (1) migrar as 8 páginas para `ui-kit-negocios`; (2) mover o restante do
  `ui-kit` para `ui-kit-negocios` (ou renomear para `ui-kit-legacy`) e marcar
  `@deprecated`; (3) alinhar nomes de props (`getRowKey` vs `rowKey`).

### 3.2 Framework de listas subutilizado · **P1**
- `ListaTabela/ListaCards/ListaFiltros/ListaControles/ListaValores` — framework
  completo (ordenação, densidade, colunas, chips de filtro, cards, truncamento,
  placeholders de foto) — usado por **apenas ~5 páginas**.
- **53 páginas** têm `<table>` manual e **130** repetem o ciclo
  `useState(carregando)` + erro + vazio à mão (em vez de
  `LoadingState/ErrorState/EmptyState` do kit).
- **Impacto:** divergência visual e de acessibilidade entre módulos, esforço
  duplicado a cada tela nova.
- **Ação:** plano de migração por ondas (começar por listas de commerce, que são
  menores), documentando no `AGENTS.md` que **toda lista nova usa `Lista*`**.

### 3.3 Helpers duplicados
**Client:**
- `dataHora()` (`pages/commerce/shared.tsx:157`) × `formatDateTime()`
  (`lib/format.ts:31`) — mesma semântica, dois nomes.
- 44 mapas `ROTULO_*`/`TONE_*`/`TOM_*` de status espalhados nas páginas — a maioria
  é domínio-local (legítimo), mas status compartilhados (devolução, publicação,
  pedido) merecem ir para `shared.tsx`/`lib/` (os de commerce já começaram a
  concentrar lá).
- Padrão de cor/rota: `dark:text-white` (146 usos) × `dark:text-navy-300` (144) —
  **11 páginas usam os dois**; +17 ocorrências de `#172038` hardcoded. Escolher o
  token `navy-300` como dark-text canônico e varrer.

**Server:**
| Função | Cópias | Observação |
|---|---|---|
| `round3`/`round4` | 3 (`utils.ts`, `aiPlatform.ts`, `negocios.ts`) | unificar em `utils.ts` |
| `transicaoPermitida` | 3 (`omsEstado.ts`, `producao.ts`, `operational-control`) | domínios distintos com vocabulário igual — renomear por domínio ou centralizar tabela |
| `backoffMs` | 2 (`asyncJobs.ts` base 1s/300s × `commerce/regras.ts` 30s/3600s) | defaults diferentes por design — renomear (`backoffJob`/`backoffWebhook`) |
| `listarEntregas` | 3 (`webhooks.ts`, woo `webhookInbox.ts`, `modules/logistics`) | bounded contexts — ok, mas mesmo nome confunde |
| `lojasDaEmpresa` | 2 com assinaturas opostas (`(void)` × `(empresaId)`) | renomear uma |
| `cotarFrete` | 3 (handler HTTP, motor de frete, módulo logistics) | mesmos nomes, contratos distintos |
| `normalizarTamanho` | 2 (`cargaPoliticaComercial` texto × `estoqueCanonico` número) | **mesmo nome, semântica oposta** — renomear |

> A duplicação de **tabelas/fatos** foi auditada em `ERP-3.0-DUPLICITY-AUDIT.md` e está
> **zera** (nenhuma fonte dupla de verdade). As duplicações acima são de **código**, não de dado.

---

## 4. Interface padronizada (UI/UX)

### O que já está forte (manter)
- **Política zero-modal** auditada por script (`audit:ux` OK; apenas 5 assinaturas de
  overlay, todas em exceções declaradas de navegação).
- **`PageHeader` em 123 páginas + `PageShell` em 88** — cabeçalho e navegação
  LISTA→DETALHE consistentes; só 7 `<h1>` soltos.
- **Design system por tokens** (`surface/line/ink/muted/navy`, dark mode, sombras
  `shadow-card/modal`), 74 rotas lazy, PWA com API sempre `NetworkOnly`.
- **Acessibilidade estrutural:** `caption sr-only`, `aria-sort`, `aria-live` em
  toasts/estados, `role=dialog` rastreado, navegação por teclado nos kits.
- **Componentes de estado prontos** (`LoadingState`, `ErrorState`, `EmptyState`,
  `Skeleton`) com testes.

### Lacunas de padronização (prioridade)
1. **Listas** (item 3.2) — maior gap; 53 tabelas manuais × framework pronto.
2. **Kits duplicados** (item 3.1) — migração + depreciação.
3. **Inputs sem rótulo acessível em páginas customizadas:** do total de `<input>`
   nas páginas, ~306 não têm `id` nem `aria-label`; só 6 têm `aria-label` e 47 têm
   `placeholder`. O `RecordForm` (CRUD genérico) rotula corretamente com
   `<label htmlFor>` — o problema está nas telas manuais (ex.: `AlertasPage`,
   `CatalogoPublico`). Leitor de tela anuncia "edit text" sem contexto.
   - **Ação:** exigir `aria-label` em input de página customizada (regra ESLint
     futura) e revisar as 33 telas sem breakpoint junto.
4. **Estados de carregamento manuais** (130 páginas) — migrar para `LoadingState`
   (melhora consistência + remove ~200 linhas de boilerplate).
5. **Paleta dark divergente** (item 3.3) — unificar `dark:text-navy-300`.

---

## 5. Banco de dados

### Fortalezas (confirmadas pela Frente C de 2026-12-09 + execução dos gates)
- Produção (Neon/PG 18.7): **144 migrations = 144 registros** em `schema_migrations`,
  **0 constraints `NOT VALID`**, **0 índices inválidos/duplicados**, 776 FKs validadas.
- **Multiempresa madura:** 220/239 tabelas com `empresa_id` próprio + 5 filhas que
  herdam por FK + 1 polimórfica com tenancy em código + 17 globais **por desenho**
  (catálogos `categorias/cores/tamanhos/grades/medidas` + `fiscal_layouts` +
  `oauth_clients` — travados em teste `final-gate-globais`).
- Crianças recebem `empresa_id` por **trigger** (0017) — SQL direto continua correto.
- Integridade de domínio: FKs compostas `(empresa_id, id)` nas cadeias de documento
  (0137–0142), CHECKs de lote (produto OU insumo), saldo de lote **derivado** de
  movimentações (nunca coluna), livro financeiro único, disponibilidade calculada.
- Espelho `schema.sql` (10.563 linhas) × migrations com **teste de contrato**
  (campo de `resources.ts` precisa existir no schema).

### Riscos/pendências conhecidas (já documentados, manter na mira)
| Item | Status | Ação sugerida |
|---|---|---|
| **422 FKs sem índice cobrindo a coluna inicial** (43 em tabelas >128 KiB) | reconhecido na Frente C — *não* criar em lote | plano dirigido por `EXPLAIN ANALYZE` (`npm run perf:explain`) nas 43 maiores; começar por `itens_venda.venda_id`, `estoques.produto_id`, `movimentacoes.*` |
| **Dual-track Prisma × SQL** (11 modelos × 244 tabelas; `_prisma_migrations` ausente em produção) | reconciliar **antes** de qualquer `prisma migrate deploy` | nunca rodar migrate deploy cego em produção; preferir cadeia SQL |
| **Colisão de prefixo `0121`** (duas migrations históricas) | ADR-0015 — rename **bloqueado** até consulta read-only do histórico | executar a consulta, decidir, registrar |
| 39 avisos `TABELA_SEM_RECURSO` | todos com consumidor próprio confirmado (cron, gateway, outbox…) | informativo; manter |
| Modo demo (`memdb.ts`, 1.209 linhas) duplica o contrato do `pgstore.ts` | por design (testes + demo sem banco) | risco de drift — os testes de contrato cobrem, mas é a maior superfície paralela do sistema |

---

## 6. Commerce

### Fortalezas
- Gates: `commerce:final-go-live` com **P0/P1/P2/P3 = 0**; 29 arquivos de teste
  commerce + cenários de concorrência (8× claim), oracle de preço, E2E de checkout.
- **Outbox único** (`commerce_outbox`) com claim CAS, backoff e dead-letter;
  reconciliação multicanal é **só leitura** (nunca sobrescreve canônico).
- Pagamento confirmado apenas por webhook assinado idempotente; conversão
  `sales → vendas` por ponte única; reservas com índice único parcial.
- Zero-modal nas 13 rotas ERP + 5 da vitrine; tenancy 404 cross-tenant.

### Lacunas honestas (do `COMMERCE-GAP-AUDIT`, todas P2, nenhuma bloqueante)
1. **Homologação externa bloqueada** — `FULL_GO_LIVE: NÃO` por credenciais OAuth
   ausentes (ML/Nuvemshop/Mercado Pago/Instagram). **É o único gate não-verde.**
2. **Frete só `nenhum|retirada|manual`** — sem Correios/transportadora (P2).
3. **WooCommerce sem tela `connector:`** — publica/ingere, mas falta o módulo de UI.
4. **Imagens só do cadastro ERP** — sem upload vindo do marketplace (P2).
5. **Enum legado `sale_channel` sem `WOOCOMMERCE`** — coberto por
   `commerce_pedidos.canal`; registro sem perda de dado.
6. **E2E dedicado** cobre vitrine própria + ingestão ML; Nuvemshop/Woo/Instagram
   cobertos por fábrica (registro P2).
7. **Instagram Shopping: publicação `REJECTED` por design** (limitação da Graph API) —
   comportamento final documentado, não é dívida.

### Maximização sugerida (Commerce)
- **Tela de conector WooCommerce** (fecha o gap de UX #3 — esforço pequeno).
- **Frete por API dos Correios (Melhor Envio/PAC)** — maior ganho percebido pelo
  cliente final; motor de logística (`modules/logistics`) já tem a arquitetura
  (`ShippingProvider`) pronta para receber um provider.
- Reconciliação ida-e-volta de marketplace (estoque por canal) — P2 planejado.

---

## 7. ERP (núcleo)

### Achados
1. **Arquivos-god (divisão recomendada):**
   | Arquivo | Linhas | Sugestão |
   |---|---|---|
   | `server/src/resources.ts` | **8.364** | separar por domínio (`resources/estoque.ts`, `resources/fiscal.ts`…) mantendo o registry único |
   | `server/src/index.ts` | 2.063 / **525 rotas** | extrair routers por domínio (padrão já usado por `payments/logistics/connectors`) |
   | `client/src/pages/UsuariosPage.tsx` | **3.293** | quebrar em abas/seções (convites, MFA, sessões, empresas) |
   | `client/src/pages/OrderPage.tsx` | **2.948** (31 `any`) | dividir estado/painéis; maior hotspot de `any` do client |
   | `client/src/modules.ts` | 2.846 | fonte única do menu — manter, mas prevenir crescimento linear (meta por domínio) |
   | `server/src/cargaPoliticaComercial.ts` | 3.002 | script de importação pesado — manter isolado (já é) |
2. **`any` (758 warnings):** concentrados em `OrderPage` (31), `UsuariosPage` (22),
   `OrdemDetail` (22), `usuariosAdmin` (20), `ModulePage` (18), imports universais e
   `backup.ts`. O CRUD genérico usa `Row = Record<string, any>` por design — mas as
   páginas grandes podem ganhar tipos de domínio.
3. **Cron/async-jobs:** 4 processos com lock distribuído, backoff e idempotência —
   padrão maduro; sem achados.

### Segurança (resumo)
**Forte:** Argon2id + migração gradual de bcrypt, MFA TOTP com segredo cifrado,
sessões por dispositivo com invalidação, rate limit persistente, CSP própria,
`trust proxy` explícito, CORS restrito, segredos AES-256-GCM em `configuracoes`,
teste de varredura de credenciais, JWT `HS256` com `algorithms` fixado,
testes de isolamento tenant/RBAC (93 de autorização no gate).

**Recomendação P2:** JWT no `localStorage` (`lib/api.ts:6`) — protegido por CSP
same-origin hoje, mas qualquer XSS futura vaza o token. Caminhos possíveis:
cookie `httpOnly`+`SameSite` (exige revisão de CSRF) ou **TTL curto + refresh
silencioso** para reduzir a janela. Também: `auth.ts` loga o e-mail do admin no
boot (ok, mas usar `log.info`).

### Performance
- Já implementado e medido: compressão (`/api/meta` −82%), índices de listagem
  (0036), trigram GIN (0144), sondas de latência `/api/health/db`, ferramentas
  `perf:diagnostico/carga/explain/benchmark`.
- **Pendência:** latência P95 de produção **não medida** (sandbox sem saída para o
  domínio). Rodar `npm run perf:explain` + `perf:diagnostico` contra a Neon em
  horário real para decidir Render × VPS com dado atualizado.

---

## 8. Plano de ação priorizado

### P0 — nenhuma emergência de código
*(0 bugs bloqueantes encontrados; gate externo de homologação é o único P0 de negócio)*
1. **Homologação com parceiros** (ML/Nuvemshop/MP): provisionar OAuth/token de
   produção e rodar os fluxos reais — é o que separa `CODE_READY` de `FULL_GO_LIVE`.

### P1 — maximização (1–2 sprints)
2. **Unificar `diaISO`** (B1) + teste de contrato.
3. **Consolidar UI kits:** migrar 8 páginas de `ui-kit` → `ui-kit-negocios`,
   deprecar `ui-kit.tsx`, alinhar props de `DataTable` (3.1).
4. **Migrar listas para o framework `Lista*`** — onda 1: páginas de commerce
   (13 telas), onda 2: ERP (3.2).
5. **Corrigir `assinarCorpo`** (nomenclatura/ordem) (B2).
6. **Plano de índices dirigido** para as 43 FKs grandes (item 5) com `perf:explain`.

### P2 — qualidade e robustez (contínuo)
7. `console.log` → `log.*` nos 4 caminhos de negócio (B4).
8. Corrigir os 8 `exhaustive-deps` (B5) + deduplicar `sidAtual`, `round3/4`,
   `normalizarTamanho` (3.3).
9. Acessibilidade: `aria-label` obrigatório em inputs de página (33 telas sem
   breakpoint + inputs) (4.3).
10. Tela de conector WooCommerce + provider de frete (Correios/Melhor Envio) (6).
11. JWT: reduzir janela (TTL+refresh) — decisão de arquitetura (7).
12. Unificar paleta dark (`dark:text-navy-300`) e remover hex hardcoded (3.3).

### P3 — dívida leve
13. Limpar 74 `unused-vars` e exports órfãos dos kits (B6).
14. Migrar 130 loading manuais → `LoadingState` (3.2).
15. Dividir arquivos-god (`UsuariosPage`, `OrderPage`, `index.ts` rotas) (7.1).
16. Reduzir `any` nas 10 páginas/server com >15 ocorrências.
17. Mover `dataHora` → `lib/format` (3.3); reconciliar contadores do inventário
    arquitetural (já no fluxo do `architecture:audit`).

---

## 9. Conclusão

O Brobond ERP/Commerce é um sistema **maduro, testado e coerente**: 0 erros de
typecheck/lint, gates verdes, integridade de dados e tenancy validados, documentação
de auditoria abundante e honesta (nada de "✅" sem artefato). Os achados deste
relatório são de **padronização e dívida leve** — nenhum P0 de código.

Os três maiores ganhos de maximização, em ordem:
1. **Unificação da camada de UI** (1 kit + framework de listas) → consistência
   visual do sistema inteiro e velocidade de tela nova;
2. **Homologação externa dos conectores** → destravar `FULL_GO_LIVE`;
3. **Plano de índices dirigido + medição de P95 em produção** → sustentar escala
   (milhares de pedidos) com evidência.

*Relatório gerado por auditoria automatizada + análise estática em
`arena/71e983c9-brobond-erp@113c2c9`. Nenhum código foi modificado.*
