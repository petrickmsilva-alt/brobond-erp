# DATABASE-MIGRATION-STANDARD — migrações e evolução do schema

**Data:** 2026-11-07 · **Branch:** `architecture/fase-1-foundation`
**Referência:** ADR-0011 (migrations), ADR-0003 (fonte canônica), ADR-0014
(Prisma×SQL).

> **Invariante.** Migração é **aditiva, idempotente e não destrutiva**. SQL
> permanece a referência oficial da estrutura.

---

## 1. Estrutura

- `db/schema.sql` — espelho estrutural (bootstrap).
- `db/bootstrap.sql` — **gerado** por `scripts/gerar-bootstrap.mjs`; testado por
  `prod-db-02-bootstrap-sync`.
- `db/migrations/NNNN_descricao.sql` — cadeia versionada, ordem **léxica**.
- `prisma/migrations/` — migrações do bounded context commerce (dual-track).

**Snapshot original deste documento (2026-11-07):** 104 migrações SQL + 7 Prisma.

## 2. Regras

1. **Nomeação:** `NNNN_descricao.sql`, sequência sem lacunas.
2. **Aditiva e idempotente:** `IF NOT EXISTS`, `ON CONFLICT DO NOTHING`,
   `ADD COLUMN IF NOT EXISTS`, blocos `DO $$ ... $$`.
3. **Nunca destrutiva automaticamente:** remover coluna/tabela/índice exige
   análise de dependências e plano de migração.
4. **Constraints** com `NOT VALID` quando o legado pode violar; `VALIDATE
   CONSTRAINT` depois, com os dados verificados.
5. **Índices** só para consultas quentes reais (não indexar por reflexo).
6. **FK composta por empresa** no padrão E4.2 (`uq_e42_*`) onde há risco de
   cross-tenant.
7. **Tabela nova** entra na migração **e** no espelho `schema.sql`.
8. **Rollback** documentado no cabeçalho da migração (ex.: 0098 descreve o
   `DROP` de manutenção autorizada) — mas nunca automático.

## 3. Execução em ambientes

- `npm run test:pg` — gate PostgreSQL real; exige `DATABASE_URL` de banco
  **vazio** e PostgreSQL **16.14**.
- `prisma validate` roda no CI (`verificar`).
- **Node 24** no CI (bug do runner `node --test` no 22 — ver `AGENTS.md`).
- `architecture:audit` regenera `docs/ERP-3.0-ARCHITECTURE-INVENTORY.json`; se o
  número de casos mudar, o JSON é commitado junto.

## 4. Divergência Prisma × SQL

Documentar e corrigir **só o escopo necessário**; nunca gerar alteração
indiscriminada. Prisma permanece restrito ao commerce (ADR-0014).

## 5. Critérios de aceite

1. Migração idempotente e reaplicável.
2. Sem operação destrutiva.
3. Espelho `schema.sql` atualizado.
4. `bootstrap.sql` regenerado quando a estrutura muda.
5. Teste de sincronia (`prod-db-02-bootstrap-sync`) verde.
6. Rollback descrito.

## 6. Snapshot operacional — auditoria read-only de 2026-12-09

A fotografia abaixo foi obtida por leitura do `main` e da branch primária
`production` do projeto Neon BROBOND-ERP. Ela complementa os números históricos
acima; não altera a fonte de verdade nem substitui a geração do inventário.

| Verificação | Resultado observado |
|---|---:|
| PostgreSQL | 18.7 |
| Tabelas no schema `public` | 244 (243 tabelas de domínio + `schema_migrations`) |
| Migrations SQL no repositório | 140 |
| Migrations SQL registradas em `schema_migrations` | 140 |
| Migrations SQL pendentes / registros sem arquivo correspondente | 0 / 0 |
| Migrations Prisma | 6 |
| Modelos Prisma | 11 |
| Constraints FK / CHECK / NOT NULL / PK / UNIQUE | 776 / 564 / 1.772 / 244 / 64 |
| Constraints não validadas | 0 |
| Índices | 990 |
| Índices inválidos ou não prontos | 0 / 0 |
| Definições de índices duplicadas exatamente | 0 |

### 6.1 Integridade das migrations

- A cadeia SQL no banco corresponde exatamente aos 140 nomes de arquivos em
  `db/migrations/`; todos estão registrados e nenhum registro aponta para
  arquivo ausente.
- A colisão histórica do prefixo `0121` permanece composta exatamente pelos
  dois arquivos documentados em ADR-0015. Ambos estão registrados pelo nome
  completo. **Não renomear** nem reordenar esses arquivos.
- As seis migrations Prisma possuem espelho SQL correspondente. A comparação
  dos comandos SQL normalizados não encontrou comandos ausentes nos espelhos.
- Os 11 modelos Prisma apontam para tabelas existentes; todas as colunas
  escalares declaradas nesses modelos existem no banco consultado.
- A tabela `_prisma_migrations` não existe nessa branch. O histórico efetivo
  observado é o runner SQL em `schema_migrations`, com 140 registros. Isso não
  foi classificado como falha de integridade, mas exige que qualquer futura
  execução de `prisma migrate deploy` seja precedida de reconciliação formal
  do histórico e validação do dual-track; não executar esse comando
  diretamente em produção como rotina de correção.

### 6.2 Constraints e índices

- Todas as constraints consultadas estão validadas; não há constraints
  `NOT VALID` pendentes.
- Todos os índices estão válidos e prontos para uso; não foram encontradas
  definições duplicadas exatas.
- A inspeção identificou 422 FKs sem índice cuja sequência inicial de colunas
  cubra integralmente a FK; 43 dessas FKs pertencem a tabelas acima de 128 KiB.
  Esse número é uma **lista de investigação**, não uma autorização para criar
  422 índices. O tamanho, cardinalidade, ações referenciais e planos de
  consultas precisam ser avaliados individualmente. A telemetria observada
  nesta janela não demonstrou volume de linhas ou consulta lenta suficiente
  para justificar uma criação indiscriminada.
- Índices com poucas leituras também não devem ser removidos apenas com base
  em `pg_stat_user_indexes`: estatísticas podem refletir janela curta,
  reinício ou sazonalidade.

### 6.3 Pendência documental

O inventário `docs/ERP-3.0-ARCHITECTURE-INVENTORY.json` disponível no `main`
foi gerado em 2026-12-03 e registra 134 migrations SQL e 243 tabelas de domínio.
A auditoria de 2026-12-09 confirmou as mesmas 243 tabelas de domínio; a 244ª
relação em `public` é `schema_migrations`, criada dinamicamente pelo runner e
intencionalmente fora do inventário DDL. A contagem de migrations SQL, porém,
subiu de 134 para 140. O JSON é artefato gerado: **não editar os contadores
manualmente**. Regenerar com `npm run architecture:audit`, revisar o diff
completo e versionar o resultado gerado. Os documentos históricos devem
continuar identificados como snapshots de suas respectivas datas.

### 6.4 Consumidores de tabelas

O inventário gerado registra 39 avisos `TABELA_SEM_RECURSO`. Pela regra do
próprio `scripts/arquitetura-audit.ts`, esses avisos significam ausência de
recurso CRUD genérico; não significam ausência de consumidor funcional. O
script cita explicitamente endpoints próprios, jobs e integrações como
caminhos legítimos. Portanto, nenhuma dessas tabelas pode ser classificada
como órfã com base apenas nesse aviso. O inventário de consumidores por SQL,
serviços, jobs, webhooks, integrações e referências dinâmicas permanece uma
atividade pendente da Frente C.

### 6.5 Decisão desta auditoria

Não foi identificada divergência referencial ativa, migration SQL pendente,
constraint não validada, índice inválido, duplicidade exata de índice ou
coluna Prisma ausente que justifique DDL corretivo imediato em produção.
Portanto, esta rodada não cria índices, não remove tabelas/colunas e não
executa migrations no banco. A próxima correção estrutural deverá partir de
evidência adicional: plano de consulta real, cardinalidade/volume, consumidor
funcional comprovado ou divergência reproduzível entre SQL, Prisma e banco.
