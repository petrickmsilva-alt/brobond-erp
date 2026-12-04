# Auditoria corretiva — Brobond ERP

Data: 2026-12-03  
Branch de trabalho: `audit-fixes`  
Branch-base preservada: `main`  
Repositório: `petrickmsilva-alt/brobond-erp`

## 1. Escopo e limites desta rodada

Foi realizada inspeção estática remota do README, contratos de autenticação, arquivos centrais de autenticação e segurança, cliente HTTP, configuração de e-mail, schema Prisma, schema SQL, configuração Render e workflow de CI.

A inspeção não equivale a uma execução local completa do monorepo. O conector GitHub permite ler e alterar arquivos, criar commits/branches e abrir PRs, mas não fornece terminal de execução do projeto. Portanto, testes, lint, typecheck, builds, Docker, migrations e testes contra PostgreSQL não podem ser declarados aprovados sem execução em runner/ambiente real.

Nenhum banco, segredo, variável de ambiente de produção ou dado operacional foi lido ou alterado. Nenhuma migration foi executada.

## 2. Alteração corretiva aplicada

### AUD-MAIL-001 — SMTP válido era detectado como desconfigurado

**Severidade:** P2 — funcionalidade / configuração.

**Evidência anterior:** `server/src/mail.ts` exigia `SMTP_PORT` em `smtpConfigurado()`, enquanto `criarTransporteSmtp()` já usava `587` como porta padrão quando a variável estava ausente.

**Impacto:** instalações SMTP com host, usuário e senha válidos, mas sem `SMTP_PORT`, eram tratadas como sem transporte de e-mail. Isso podia impedir convites, recuperação de senha e notificações, apesar de o próprio transporte possuir uma porta padrão.

**Correção:** `smtpConfigurado()` agora exige somente `SMTP_HOST`, `SMTP_USER` e `SMTP_PASS`. A porta continua opcional e é resolvida pelo transporte como 587 (ou 465 quando explicitamente configurada).

**Teste de regressão adicionado:** `server/test/mail-config.test.ts` cobre:
- SMTP sem porta explícita;
- SMTP com porta explícita;
- ausência de credencial obrigatória;
- transporte HTTP independente e prioritário.

## 3. Autenticação e segurança — arquitetura observada

- Senhas: Argon2id com migração gradual de hashes bcrypt legados.
- MFA: TOTP obrigatório para administradores; ticket intermediário de MFA não é token de acesso.
- Tokens de convite e reset: token aleatório e persistência apenas do hash SHA-256.
- Sessões: JWT HS256 com `sid`, sessão persistida, expiração e revogação.
- Autorização: identidade validada no backend, permissões por recurso e escopo multiempresa.
- MFA em repouso: segredo TOTP cifrado com AES-256-GCM.
- Frontend: JWT mantido em `localStorage` e enviado em `Authorization: Bearer`.

**Risco residual para revisão dedicada:** armazenamento do bearer token em `localStorage` amplia o impacto de qualquer XSS executável na origem. Não foi identificada nesta inspeção uma cadeia XSS explorável; a recomendação é avaliar CSP, superfícies HTML dinâmicas e a viabilidade de sessão em cookie HttpOnly/Secure/SameSite com proteção CSRF, considerando a arquitetura atual e clientes integrados.

## 4. Banco e migrations — guardrails verificados

- O README e o schema Prisma definem `db/schema.sql` + `db/migrations/*.sql` como fonte de verdade do ERP.
- Prisma cobre um contexto técnico parcial de Commerce; não deve ser tratado como dono do schema inteiro.
- `prisma migrate dev` é expressamente proibido contra o banco operacional.
- O workflow CI possui job com PostgreSQL descartável, migrações, validações e smoke E2E.
- Não foi executada migration nesta auditoria. Nenhum comando de schema foi disparado contra produção.

**Regra de segurança:** qualquer correção futura de schema precisa ser testada em banco descartável e respeitar o contrato dual-track. Migrations com DROP, TRUNCATE, exclusões em massa, renomeações destrutivas ou backfills sem reversão exigem revisão explícita e não serão aplicadas à produção por esta branch.

## 5. Itens ainda pendentes de auditoria executável

Os itens abaixo permanecem abertos porque exigem inspeção adicional, testes de integração ou execução no ambiente:

| Área | Próxima verificação obrigatória | Estado |
|---|---|---|
| Backend | Revisão de rotas, validação, tratamento de erros e transações por domínio | Pendente |
| Frontend/UX | Inventário visual e funcional de todas as telas, acessibilidade, responsividade e estados vazios/erro/loading | Pendente |
| RBAC | Testes negativos por perfil, recurso e empresa em rotas HTTP; WebSocket não existe mais no código ativo | Pendente |
| OAuth/conectores | Validação de callback implementada nesta branch; allowlist dos hosts de API, segredos de webhook e homologação externa ainda pendentes | Parcial |
| Banco | Integridade FK/índices, dual-track, rollback e execução integral das migrations em PostgreSQL descartável | Pendente |
| Dependências | `npm audit`, dependências órfãs, duplicidade e compatibilidade Node 24 | Pendente |
| Performance | Worker de importação limitado a um lote simultâneo por processo; profiling de CPU/memória, consultas lentas, N+1, payload e carga ainda pendentes | Parcial |
| Docker | Build e smoke do Dockerfile/Compose aplicável em ambiente isolado | Pendente |
| CI | Execução de todos os gates no commit da branch e análise dos logs | Pendente |

## 6. Critérios de conclusão

A auditoria só poderá ser marcada como concluída quando:
1. os gates de CI estiverem verdes no head final de `audit-fixes`;
2. lint, typecheck, testes client/server, build client/server e auditorias arquiteturais/UX terminarem sem falhas;
3. migrations forem validadas e executadas somente em PostgreSQL descartável;
4. Docker build e smoke forem aprovados, quando houver configuração Docker versionada;
5. cada finding tiver severidade, evidência, correção, teste e estado;
6. o Pull Request for aberto contra `main`, sem merge automático.

## 7. Proteção da produção

Esta rodada não alterou `main`, não executou deploy, não acessou o banco de produção, não alterou variáveis/segredos e não realizou operações em dados comerciais.

## 8. Continuidade da auditoria — 2026-12-03

### 8.1 Correções adicionais nesta branch

| ID | Severidade | Evidência | Correção | Teste/evidência |
|---|---|---|---|---|
| AUD-OAUTH-001 | P2 — segurança/configuração | `resolveStaticRedirectUri` aceitava URLs explícitas sem validar caminho canônico, query/fragmento ou host privado; o diagnóstico de prontidão usava validação mais fraca | `app-url.ts` agora valida URLs estáticas e dinâmicas, rejeita host local/privado/reservado em produção e exige callback canônico; `connector.service.ts` usa o mesmo validador no readiness | Regressões adicionadas em `server/test/connectors.test.ts`; ainda sem execução observada |
| AUD-API-001 | P1 — segurança/configuração | Overrides de base URL podiam encaminhar access tokens, client secret ou app secret para host arbitrário: Mercado Livre, Mercado Pago, Nuvemshop, Instagram, gateway legado e GitHub App | Novo `provider-url.ts` permite override em desenvolvimento/teste, mas em produção/Render exige HTTPS, porta padrão, ausência de credenciais/query/fragmento e hostname oficial exato de cada provedor | Testes unitários adicionados em `server/test/provider-url.test.ts`; ainda sem execução observada |
| AUD-WOO-001 | P2 — SSRF/credenciais | O fluxo WooCommerce single-store (`WOOCOMMERCE_URL`) usava apenas `normalizarOrigem`, sem o bloqueio de IP interno/HTTPS em produção já aplicado no multi-store; chamadas enviam Basic Auth | `configLoja()` e `urlLoja()` agora usam `validarUrlLoja`, recusando destinos internos e HTTP em produção antes de usar as credenciais | Regressão adicionada em `server/test/loja.test.ts`; ainda sem execução observada |
| AUD-LOG-001 | P2 — SSRF/transporte | `httpExterno` aceitava HTTP público em produção e seguia redirects automaticamente, permitindo downgrade ou redirect para destino não validado | Exige HTTPS em produção/Render e usa `redirect: 'manual'`; 3xx retorna como falha sem seguir Location | Regressões adicionadas em `server/test/logistics-engine.test.ts`; DNS rebinding por domínio público permanece residual conhecido |
| AUD-API-002 | P1 — segurança/segredo de e-mail | `MAIL_HTTP_URL` aceitava endpoint arbitrário e enviava `MAIL_HTTP_KEY` como Bearer, sem validar o destino | `resolveMailHttpUrl` usa allowlist HTTPS de host exato: Resend por padrão; provedor compatível customizado exige `MAIL_HTTP_ALLOWED_HOSTS`. Configuração documentada em `server/.env.example` | Testes adicionados em `server/test/mail-http-url.test.ts`; ainda sem execução observada |
| AUD-XSS-001 | P2 — injeção HTML refletida | `server/src/connectors.ts` refletia `error_description`/mensagens externas em HTML sem escaping no callback OAuth público. A CSP global atual bloqueia scripts inline, mas a saída ainda permitia injeção de markup e conteúdo de phishing | Render extraído para `server/src/oauthCallbackHtml.ts`; título, mensagem e URL do link são escapados e limitados em tamanho antes da interpolação | `server/test/oauth-callback-html.test.ts` cobre script/img e injeção em atributo; ainda sem execução observada |
| AUD-PERF-001 | P1 — disponibilidade/performance | Poller de importação executado a cada 5 s podia chamar `processarProximoLoteImportacaoUniversal` novamente enquanto um lote anterior ainda rodava, sem limite local de concorrência | Worker agora aplica single-flight: no máximo um lote ativo por processo; coordenação distribuída por lease continua preservada | Teste PostgreSQL de concorrência adicionado em `server/test/pg-importacao-universal-lotes.test.ts`; ainda sem execução observada |
| AUD-DEPLOY-001 | P2 — confiabilidade | `render.yaml` usava `npm install --include=dev`, diferente do CI, que instala pelo lockfile com `npm ci` | Build da Render agora usa `npm ci --include=dev` antes dos builds e do prune | Alteração estática conferida; build da Render não executado |
| AUD-MAIL-001 | P2 — funcionalidade | `smtpConfigurado()` exigia `SMTP_PORT` embora o transporte tenha porta padrão | Porta opcional; exige host, usuário e senha | Testes unitários adicionados; ainda sem execução observada |

### 8.2 Revalidação de findings históricos

- A antiga configuração WebSocket citada como R-6 não existe mais no código ativo (`server/src/websocket.ts` não está presente na branch). O finding é histórico e não deve ser tratado como correção pendente.
- O antigo R-9 de SMTP foi corrigido por AUD-MAIL-001.
- A antiga vulnerabilidade de webhook do Mercado Livre sem segredo não está no estado descrito pelo relatório de 2026-11-03: o handler atual falha fechado quando o segredo não está configurado.
- A antiga aceitação fail-open do webhook Mercado Pago também não corresponde ao código atual: a verificação sem segredo recusa a entrega.
- Os riscos de duplicação de anúncios foram mitigados por atualização idempotente e controles de suspensão; a homologação real de marketplace continua pendente e não deve ser inferida dos testes locais.
- R-7 (URLs base de APIs substituíveis por ambiente sem allowlist) foi tratado por AUD-API-001 nos clientes de Mercado Livre, Mercado Pago, Nuvemshop, Instagram, gateway legado e GitHub App. R-15 (contrato de autenticação Nuvemshop 2025-03 sem leitura externa conclusiva) permanece pendente e depende de evidência oficial/homologação.

### 8.3 Performance — estado observado no código

- `filaCargaComercial` e `filaImportacaoUniversal` fazem polling de 5 s; o worker de carga comercial já possui guarda local, e o worker de importação agora também possui single-flight.
- `processarComercioAgendado` é chamado a cada 60 s e usa coordenação/lease para evitar execução concorrente duplicada.
- O motor analítico `Meu Negócios` tem ciclo configurável por `NEGOCIOS_AUTO_REFRESH_MS`, padrão de 15 min; valor `0` desliga o ciclo. Não foi alterado sem medição de impacto na atualização dos indicadores.
- A telemetria de frontend agrega amostras e só envia quando há dados na fila; o timer não dispara requisição vazia.
- A instância Render permanece no plano `free` no blueprint. Cold start e fração de CPU são limitações de infraestrutura, não defeitos corrigíveis por remoção arbitrária de timers.

### 8.4 Execução e limites atuais

- O workflow `.github/workflows/ci.yml` foi localizado e contém typecheck, testes server/client, smoke, auditorias, builds e PostgreSQL 16.14.
- A consulta de execuções do GitHub Actions para o head `05a46319e3edea3d28fe73b532282f0c967c95e5` retornou listas vazias para `push` e `pull_request`. Portanto, nenhum gate está comprovadamente verde nesta rodada.
- O conector GitHub não fornece execução de comandos no terminal do projeto. `npm ci`, testes, lint, typecheck, build, `test:pg`, migrations e Docker continuam sem execução observada nesta sessão.
- O inventário de performance e segurança permanece em andamento. Este documento é um relatório de continuidade, não a declaração de auditoria integral concluída.
### 8.5 Gate operacional de saneamento do histórico comercial

| ID | Severidade | Evidência | Estado |
|---|---|---|---|
| AUD-DATA-001 | P1 — integridade/execução operacional | `db/migrations/0014_drop_shopee_and_tiktok_connectors.sql` apaga `sale_items` e `sales` dos canais SHOPEE/TIKTOK e remove eventos, estados OAuth e registros dos conectores. A própria migration registra decisão da diretoria de expurgar os dados; `docs/OPERACAO-SANEAMENTO-GO-LIVE.md` classifica `sales`/`sale_items` como dados transacionais fictícios de homologação e preserva estoque físico. | **Não é tratado como defeito de regra neste momento:** a exclusão está documentada como intencional no contexto do saneamento pré-go-live. A aplicação no banco publicado e a presença de algum dado real nesses canais continuam sem verificação. Migration histórica não foi alterada. |

**Interpretação revisada após cruzamento documental:** a migration declara expurgo aprovado pela diretoria e o runbook operacional define as vendas e itens como dados fictícios de homologação, com estoque físico como dado real protegido. Portanto, a exclusão parece fazer parte da operação autorizada de saneamento, não apenas da remoção técnica dos conectores. Ainda assim, é uma operação destrutiva e precisa de backup recuperável, identificação do banco alvo e verificação de que não há vendas reais nesses canais.

**Próximo procedimento seguro (somente leitura até validação operacional):**
1. Consultar em produção se `0014_drop_shopee_and_tiktok_connectors.sql` consta em `schema_migrations` e registrar a data de aplicação.
2. Se ainda não aplicada e os enums antigos existirem, bloquear a execução automática até decisão sobre preservação/mapeamento das vendas históricas.
3. Se já aplicada, localizar backup/branch do banco anterior à migration e restaurá-lo em banco isolado para comparar `sales`, `sale_items` e trilhas dos conectores.
4. Não restaurar backup diretamente sobre produção. Qualquer recuperação deve reconciliar IDs, referências, pagamentos e estoque, com plano de reversão e autorização expressa.

**Consulta de verificação (somente leitura; não executar antes de confirmar o nome real da tabela de histórico de migrations):**

```sql
SELECT id FROM schema_migrations
WHERE id = '0014_drop_shopee_and_tiktok_connectors.sql';

SELECT channel::text AS canal, count(*) AS registros
FROM sales
GROUP BY channel::text
ORDER BY channel::text;
```

Não foi consultado banco de produção, não foi executada esta consulta e nenhum dado foi alterado. AUD-DATA-001 permanece como gate operacional de verificação/backup, não como ordem para alterar a migration.

## 9. Revalidação por GitHub Actions — 2026-12-04

### 9.1 Evidência CI no commit de referência `00bb27981e2c2f1e52f9940bc0aacdfe20eddcd0`

- **Push CI #1269:** conclusão `success`. Job `verificar` e job `testes-postgres` concluídos com sucesso.
- **Regras de negócio no push:** 2.784 testes aprovados, 0 falhas, 102 skips declarados pelo próprio conjunto.
- **PostgreSQL 16.14:** migrations + concorrência de saldo, coordenação de cron entre processos, recovery em banco vazio, dual-track Prisma e smoke E2E concluídos com sucesso.
- **Typecheck API e frontend, testes client, smoke em memória, auditoria de menu, Commerce go-live gate, inventário arquitetural, typecheck do domínio, Prisma validate, lint, build frontend e build API:** todos concluídos com sucesso no job de verificação.
- **Lint:** exit code 0, porém com avisos: 78 ocorrências de `@typescript-eslint/no-unused-vars` e 6 avisos de hooks/dependências React, além de diretivas ESLint não utilizadas. Esses avisos não foram tratados como falhas de build e continuam no backlog de limpeza com revisão funcional.
- **Dependências:** `npm ci` reportou 16 vulnerabilidades (13 moderadas, 2 altas, 1 crítica). O log de instalação não expõe os advisories completos; nenhuma atualização automática foi aplicada.

### 9.2 Divergência entre eventos do CI

- **Pull request CI #1270:** o job PostgreSQL passou, mas `verificar` falhou em 1 teste de cifra; 2.783 passaram e 102 foram ignorados.
- O teste substituía os dois últimos caracteres do ciphertext pelo literal `AA`. Se o ciphertext aleatório já terminasse em `AA`, o payload não mudava e o teste tentava decifrar o valor original. A falha observada foi `'abc' !== null`, consistente com essa colisão do fixture e não com evidência de quebra do AES-GCM.
- Correção no head posterior: adulteração agora altera o último caractere de forma garantida e verifica que o payload mudou. O helper `comEnv` também serializa alterações temporárias de `process.env` e do cache de chaves para evitar interferência entre testes concorrentes.
- **Importante:** a correção foi commitada depois do CI #1269/#1270. Não há execução CI observada para os commits posteriores; portanto, não declarar a correção revalidada até uma execução no head atual.

### 9.3 Diagnóstico de dependências adicionado

Foi adicionado ao workflow um passo não bloqueante que executa `npm audit --json` e imprime metadados, pacote, severidade, alcance afetado, advisories e disponibilidade de correção. O passo não modifica o lockfile e não executa `npm audit fix`. Ainda aguarda execução no CI para obter a lista concreta dos 16 findings.

### 9.4 Findings adicionais

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-TEST-001 | P2 — confiabilidade do CI | Fixture de adulteração criptográfica podia, com probabilidade baixa, substituir o sufixo por seu próprio valor e não adulterar o payload | Corrigido no teste com mutação determinística e serialização do helper de ambiente; pendente reexecução no head final |
| AUD-DEP-002 | P1 — cadeia de suprimentos | Instalação do lockfile reportou 1 vulnerabilidade crítica, 2 altas e 13 moderadas | Diagnóstico por advisory adicionado ao CI; pacote/alcance/fix ainda pendentes, sem upgrade cego |
| AUD-LINT-001 | P3 — manutenção/qualidade | Lint conclui com sucesso mas reporta 78 avisos de variáveis/imports não utilizados, 6 avisos de hooks React e diretivas disable obsoletas | Backlog de revisão por módulo; remover apenas após confirmar que não oculta lógica ou dependência intencional |

### 9.5 Estado da validação após os últimos commits

- O último CI completo comprovado é o push CI #1269 no commit de referência acima, não o head atual.
- O PR CI #1270 divergiu e falhou apenas no teste de cifra descrito em AUD-TEST-001; PostgreSQL passou.
- Foram adicionados commits posteriores para corrigir o fixture e enriquecer o diagnóstico de npm audit. A consulta por execuções para esses commits retornou listas vazias.
- Portanto, o estado correto é: **baseline técnico forte aprovado no commit de referência; validação do head atual pendente**.


### 9.6 Nova finding — HTML injection em relatórios agendados

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-XSS-002 | P2 — injeção HTML em e-mail | `server/src/scheduled.ts` interpolava nomes de produtos/insumos, locais de estoque e status em tabelas HTML enviadas por e-mail sem escapar os valores. Um usuário com permissão de cadastro poderia inserir markup que seria interpretado pelo cliente de e-mail | Adicionada `escaparHtmlRelatorio` e aplicada em todos os campos textuais originados dos cadastros nos relatórios de posição, alertas e vendas. Teste de regressão injeta `<img src=x onerror=alert(1)>` em nome/local e verifica saída escapada. Correção commitada; ainda aguarda execução no CI do head atual |


### 9.7 Nova finding — complexidade quadrática nos relatórios de estoque

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-PERF-002 | P2 — CPU/latência em relatórios agendados | `relatorioPosicaoEstoque` procurava cada produto com `Array.find` dentro do loop de até 5.000 linhas de estoque sobre até 2.000 produtos. `relatorioAlertas` repetia o padrão para produtos e insumos. Pior caso: milhões de comparações por empresa em um único ciclo de relatório | Substituída a busca aninhada por mapas indexados por ID, reduzindo lookup de O(N×M) para O(N+M) e mantendo o resultado. Testes de isolamento/relatórios existentes cobrem os dados de saída; execução no head atual ainda pendente |


### 9.8 Nova finding — previsão de demanda com complexidade explosiva e N+1

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-PERF-003 | P1 — latência/CPU | `predicaoDemanda` varria vendas e todos os itens para cada produto e cada um dos 6 meses (O(P×6×V×I)). `predicaoInsumos` filtrava todos os itens por produto e disparava duas consultas sequenciais por produto com necessidade; além disso, carregava vendas sem filtrar status e deixava a variável sem uso, contando itens de vendas canceladas | Agregação única de quantidades por produto/mês, com datas normalizadas por `diaISO`; insumos contam apenas vendas faturadas/entregues nos últimos seis meses; fichas e itens de ficha são carregados em páginas e indexados em mapas, removendo N+1; lookup de insumo também indexado. Teste multiempresa ampliado para provar que venda cancelada não entra no consumo. Ainda sem CI no head atual |


### 9.9 Nova finding — relatórios com N+1 de referências e buscas repetidas

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-PERF-004 | P1 — latência/carga do PostgreSQL | `validarReferenciasRelatorio` executava `findOneWhere` sequencialmente para cada FK de cada linha, podendo gerar milhares/dezenas de milhares de round-trips. Relatórios de posição/ABC/estoque mínimo também repetiam `Array.find` sobre catálogos dentro dos loops | Validação agora agrupa IDs por tabela e empresa e usa `findManyByIds` em lote, mantendo isolamento de tenant; mapas de produtos/insumos eliminam buscas lineares repetidas nos relatórios. Testes funcionais existentes permanecem como cobertura; CI do head atual pendente |


### 9.10 Nova finding — montagem da grade de produto com busca repetida

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-PERF-005 | P2 — CPU/latência no detalhe de produto | `server/src/detail.ts` construía a matriz locais × tamanhos e executava `estoques.rows.find` para cada célula, varrendo novamente até 1.000 saldos por célula | Criado índice em memória por chave local+tamanho, preservando a regra anterior de primeira linha em caso de duplicidade. Complexidade cai de O(L×T×E) para O(E+L×T). Execução no head atual pendente |


### 9.11 Nova finding — injeção HTML e CR/LF nos e-mails de notificação

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-XSS-003 | P2 — injeção HTML/cabeçalho de e-mail | `server/src/notifications.ts` interpolava nomes, locais, unidades, CRM (tipo, vínculo, prioridade e resumo), usuário e fornecedor em templates HTML sem escaping. O assunto era montado com campos livres sem remover CR/LF | Adicionada `escaparHtmlNotificacao` para todos os campos textuais dinâmicos, e `assuntoNotificacaoSeguro` remove CR/LF/tab, normaliza espaços e limita 200 caracteres. Teste de regressão injeta markup e CRLF em lembrete CRM e verifica o HTML e o assunto. Ainda aguarda CI no head atual |


### 9.12 Nova finding — custo de ficha no motor analítico em memória

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-PERF-006 | P3 — CPU em modo demonstração/testes | `cmvUnitarioMemoria` buscava produto com `find`, reordenava todas as fichas e filtrava todos os itens da ficha para cada produto, embora calculasse o catálogo inteiro na primeira chamada | Índices de produto, ficha mais recente por produto e itens por ficha são montados uma vez e reutilizados. A regra de selecionar a ficha de maior ID foi preservada. Execução no head atual pendente |


### 9.13 Nova finding — coalescing GET podia cruzar a troca de empresa ativa

| ID | Severidade | Evidência | Correção/estado |
|---|---|---|---|
| AUD-TENANT-001 | P1 — isolamento multiempresa no frontend | `client/src/lib/api.ts` coalescia GETs usando somente método+caminho. O CompanySwitcher troca o JWT (claim `emp`) ao mudar de empresa; uma leitura iniciada em A ainda em voo podia ser compartilhada com a mesma rota iniciada depois da troca para B | Chave de coalescing agora inclui o contexto Authorization efetivo e headers da requisição, além de método/caminho. Teste mantém duas requisições em voo com tokens A/B, verifica dois fetches e respostas isoladas. Ainda aguarda CI no head atual |


### 9.14 Detalhamento do npm audit — lockfile raiz

Execução do CI #1336 (commit `504bfde5ce128eabc1abefabe747c112c3c52a21`) confirmou **16 findings: 13 moderate, 2 high, 1 critical**. Pacotes/versões instalados no lockfile e caminhos reportados:

| Pacote | Versão instalada | Severidade reportada | Origem/observação |
|---|---:|---|---|
| `cross-spawn` | 7.0.6 | Critical + High | Dependência do ESLint; advisories de command/argument injection em Windows; correção sem major disponível |
| `ws` | 8.22.0 | High | Dependência de jsdom; DoS por respostas pong automáticas sem limite; correção sem major disponível |
| `react-router` | 6.30.6 | High + Moderate | Transitivo de `react-router-dom`; open redirect, constructor injection em SSR hydration e ReDoS; npm propõe `react-router-dom@7.18.7` (major) |
| `react-router-dom` | 6.30.6 | Moderate | Dependência direta do client; a remediação reportada acompanha a major 7 |
| `@typescript-eslint/eslint-plugin` | 8.69.0 | Moderate | Dependência direta da raiz; advisories transitivos de type-utils/utils |
| `@typescript-eslint/parser` | 8.69.0 | Moderate | Dependência direta da raiz; advisory via typescript-estree |
| `@typescript-eslint/type-utils` | 8.69.0 | Moderate | Transitivo do plugin |
| `@typescript-eslint/typescript-estree` | 8.69.0 | Moderate | Transitivo; depende de minimatch |
| `@typescript-eslint/utils` | 8.69.0 | Moderate | Transitivo do plugin/parser |
| `exceljs` | 4.4.0 | Moderate | Dependência direta do server; advisory via uuid; npm sugere downgrade para 3.4.0, não aprovado sem avaliar compatibilidade |
| `uuid` | 8.3.2 | Moderate | Transitivo de exceljs; range vulnerável abaixo de 11.1.1 |
| `glob` | 11.1.0 (Workbox) | Moderate | Transitivo de workbox-build; advisory requer versão corrigida 13.0.7 ou superior |
| `minimatch` | 10.2.6 | Moderate | Transitivo de typescript-estree/Workbox; range vulnerável até 11.0.7 |
| `terser` | 5.51.2 | Moderate | Transitivo de @rollup/plugin-terser; correção 5.51.3 |
| `vite-plugin-pwa` | 1.3.0 | Moderate | Dependência direta do client; advisory herdado de workbox-build/glob; npm sugere downgrade para 1.1.0 |
| `workbox-build` | 7.4.1 | Moderate | Transitivo de vite-plugin-pwa; depende de glob vulnerável |

**Remediação segura em andamento:** adicionado passo no CI que executa `npm audit fix --package-lock-only --ignore-scripts` somente no runner descartável, depois dos testes, e publica o lockfile proposto como artefato de 3 dias. Isso não altera `package.json`, branch ou lockfile versionado. O artefato será revisado e só então aplicado manualmente; major upgrades e downgrades não serão aceitos sem testes.

**Observação:** o relatório JSON foi coletado no commit 504bfde; a lista e as versões serão reavaliadas após o próximo CI, pois o lockfile pode mudar durante a remediação.
