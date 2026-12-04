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
| RBAC | Testes negativos por perfil, recurso e empresa em rotas HTTP e WebSocket | Pendente |
| OAuth/conectores | Allowlist de hosts de API e callback; proteção contra SSRF e vazamento de tokens | Pendente |
| Banco | Integridade FK/índices, dual-track, rollback e execução integral das migrations em PostgreSQL descartável | Pendente |
| Dependências | `npm audit`, dependências órfãs, duplicidade e compatibilidade Node 24 | Pendente |
| Performance | Profiling de CPU/memória, consultas lentas, N+1, payload e concorrência | Pendente |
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
