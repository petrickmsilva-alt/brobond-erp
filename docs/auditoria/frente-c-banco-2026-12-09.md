# Frente C — Auditoria de banco de dados e integridade

**Data da coleta:** 2026-12-09  
**Repositório:** `petrickmsilva-alt/brobond-erp`  
**Baseline:** `main` em `4cfbd908e9542cb75d78d60f69c2855009ceda2e`  
**Banco consultado:** projeto Neon BROBOND-ERP, branch primária `production`, database `neondb`  
**Método:** consultas SQL somente leitura, inspeção de catálogo PostgreSQL, comparação do histórico de migrations, leitura do schema Prisma e comparação dos espelhos SQL.

## 1. Resultado executivo

A estrutura efetiva consultada está consistente nos principais controles de integridade: todas as 140 migrations SQL do repositório estão registradas no banco; não há constraints não validadas; todos os índices estão válidos/prontos; os seis arquivos de migration Prisma têm espelhos SQL completos; e nenhuma coluna escalar declarada nos 11 modelos Prisma está ausente do banco.

**Não foi autorizada nem executada qualquer escrita no banco de produção.** A auditoria não encontrou base técnica para criar centenas de índices ou remover tabelas/índices sem comprovação de impacto.

## 2. Evidências

| Controle | Resultado |
|---|---:|
| PostgreSQL | 18.7 |
| Tabelas em `public` | 244 (243 de domínio + `schema_migrations`) |
| Arquivos SQL em `db/migrations` | 140 |
| Registros em `schema_migrations` | 140 |
| Arquivos pendentes | 0 |
| Registros sem arquivo correspondente | 0 |
| Migrations Prisma / modelos Prisma | 6 / 11 |
| FKs validadas | 776 |
| CHECK validadas | 564 |
| NOT NULL | 1.772 |
| PK | 244 |
| UNIQUE | 64 |
| Constraints não validadas | 0 |
| Índices | 990 |
| Índices inválidos / não prontos | 0 / 0 |
| Definições exatas de índice duplicadas | 0 |

### 2.1 Histórico SQL

A lista de 140 arquivos SQL foi comparada com os IDs registrados em
`schema_migrations`. A diferença foi vazia nos dois sentidos.

A colisão histórica de prefixo `0121` continua presente nos dois nomes
documentados em ADR-0015 e ambos constam no histórico de produção. Não é
defeito novo e não deve ser corrigida por rename.

### 2.2 Prisma × SQL × banco

- 11 modelos Prisma: todas as tabelas existem no banco.
- Todas as colunas escalares declaradas nos modelos existem no banco.
- 6 migrations Prisma: cada uma possui espelho em `db/migrations`.
- Comparação dos comandos normalizados: zero comandos ausentes nos espelhos.
- `_prisma_migrations` não existe na branch consultada. O histórico observado
  do runner SQL é `schema_migrations`, com 140 registros. Antes de qualquer
  uso operacional de `prisma migrate deploy`, reconciliar formalmente esse
  estado com o dual-track e validar a execução; não disparar o comando em
  produção como tentativa de correção.

### 2.3 Integridade referencial

As 776 FKs e as 564 CHECK constraints estão validadas. Não há constraints
pendentes em estado `NOT VALID`.

A inspeção encontrou 422 FKs sem índice cuja sequência inicial de colunas
cubra a FK integralmente; 43 estão em tabelas com tamanho superior a 128 KiB.
Isso não significa 422 defeitos: índices têm custo de escrita e armazenamento,
e o índice adequado depende da cardinalidade, da consulta e da ação referencial.
Nenhuma criação em lote é segura sem plano de consulta e volume comprovados.

### 2.4 Performance e redundância

- Nenhuma definição exata de índice duplicada foi encontrada.
- Nenhum índice inválido ou não pronto foi encontrado.
- A lista de índices com baixa contagem de scans foi tratada apenas como
  candidata a investigação. Não remover índices por estatística isolada.
- A janela de estatísticas consultada não apresentou consulta com tempo
  acumulado relevante que justificasse DDL de performance imediato.

## 3. Divergência do inventário gerado

O arquivo `docs/ERP-3.0-ARCHITECTURE-INVENTORY.json` foi gerado em
2026-12-03 e registra 134 migrations SQL e 243 tabelas de domínio. A auditoria
confirmou as mesmas 243 tabelas de domínio em 2026-12-09; a 244ª relação em
`public` é `schema_migrations`, criada dinamicamente pelo runner e fora do
inventário DDL. A contagem SQL, entretanto, passou de 134 para 140.

O inventário é gerado por `npm run architecture:audit`; os contadores não
devem ser alterados manualmente. A atualização exige executar o gerador no
checkout do repositório, revisar o JSON completo e versionar o artefato
resultante.

## 4. Inventário de consumidores funcionais

O inventário gerado registra 39 avisos `TABELA_SEM_RECURSO`. A regra do
`arquitetura-audit.ts` verifica ausência de recurso CRUD genérico; não é um
detector de tabelas órfãs. Foi feito um primeiro rastreamento desses 39
avisos em código, funções PostgreSQL e consumidores de domínio. Os caminhos
confirmados incluem:

- `async_jobs` → `server/src/asyncJobs.ts`;
  `carga_politica_comercial_jobs` → `server/src/cargaPoliticaComercial.ts`;
- `fin_periodos_travas_empresa` → função PostgreSQL
  `fin_travar_empresa_periodo`, chamada por `financeiroPeriodos.ts`,
  `gateway.ts` e `modules/payments/infrastructure/locking.ts`;
- `connector_events`, `connector_oauth_states` e `connectors` →
  `modules/connectors/core/*` e `server/src/connectors.ts`;
- `gateway_*` e `payment_*` → `modules/payments/*`, `gateway.ts`,
  `financeiroPeriodos.ts` e reconciliação de webhooks;
- `logistics_*` → `modules/logistics/*`;
  `importacao_universal_*` → `server/src/importacaoUniversal*`;
- `wms_ondas` e `wms_tarefas` → `server/src/wmsDirigido.ts`;
  `produto_abc` → `server/src/negocios.ts`;
- `webhooks` e `webhook_entregas` → `server/src/webhooks.ts` e
  `server/src/pgstore.ts`.

Não foi confirmado objeto órfão entre os 39 avisos nessa primeira passagem.
Isso ainda não equivale a uma prova exaustiva dos 243 objetos de domínio:
continuam pendentes o rastreamento integral de tabelas sem `empresa_id`,
referências dinâmicas, consultas montadas por composição e consumidores fora
do backend principal. Nenhuma tabela deve ser removida com base apenas no
inventário de CRUD.

## 5. Correções aplicadas nesta rodada

1. Atualizado o padrão de migrations para distinguir o snapshot histórico de
   2026-11-07 da fotografia operacional de 2026-12-09.
2. Documentada a reconciliação completa de 140 migrations SQL e a validação
   dos seis espelhos Prisma.
3. Documentada a ausência de `_prisma_migrations` e o cuidado obrigatório
   antes de qualquer execução de `prisma migrate deploy`.
4. Registrada a lista de FKs sem índice como investigação orientada por
   evidências, sem gerar índices indiscriminadamente.
5. Registrada a pendência de regenerar o inventário arquitetural.

## 6. Não executado deliberadamente

- Nenhum `CREATE INDEX`, `DROP INDEX`, `ALTER TABLE`, `DELETE`, `UPDATE`
  ou `TRUNCATE` no banco consultado.
- Nenhuma renomeação de migration.
- Nenhuma remoção de tabela, coluna ou constraint.
- Nenhuma execução de `prisma migrate deploy`.
- Nenhuma alteração direta em `main`.

## 7. Próximas validações para encerrar a Frente C

1. Executar `npm run architecture:audit` no checkout do baseline e revisar
   o inventário gerado.
2. Executar `npm run test:pg` em banco descartável vazio PostgreSQL 16.14.
3. Executar `npm run db:validate` e os testes de dual-track Prisma × SQL.
4. Analisar individualmente as FKs sem índice com base em consultas reais,
   cardinalidade e ações de exclusão/atualização.
5. Concluir o rastreamento integral das 243 tabelas de domínio — a primeira
   passagem sobre os 39 avisos de ausência de CRUD genérico não encontrou
   órfãos confirmados; ainda faltam tabelas sem `empresa_id`, referências
   dinâmicas e consumidores fora do backend principal.
6. Só então propor DDL aditivo específico, com teste de migração, espelho em
   `db/schema.sql`, bootstrap regenerado e plano de rollback documentado.

**Conclusão:** os controles centrais de integridade do banco passaram nesta
auditoria read-only. A Frente C ainda não está encerrada: permanecem a
regeneração do inventário, a execução dos gates em checkout e a investigação
semântica de consumidores e índices.