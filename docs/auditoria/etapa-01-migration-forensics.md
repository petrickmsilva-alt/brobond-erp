# ETAPA 01 — MIGRATION FORENSICS E RECONCILIAÇÃO 0121

**Atualização:** 2026-12-15 · **Escopo:** identidade de migrations SQL · **Produção:** somente leitura; nenhuma migration foi aplicada neste trabalho.

## 1. Diagnóstico e evidência

O runner `server/src/db.ts` usa o nome completo do arquivo como chave primária em `schema_migrations`, ordena os arquivos lexicalmente e registra cada migration na mesma transação do DDL.

O repositório continha dois arquivos com prefixo `0121`:
- `0121_operational_control_plane.sql`
- `0121_perf_busca_trigram_e_listagens.sql`

A colisão era de convenção, mas impedia uma sequência de prefixos única. Renomear o segundo arquivo sem reconciliar o ledger faria o runner executar seu SQL novamente sob o nome novo.

### Consulta READ-ONLY realizada no banco de produção

Projeto `quiet-darkness-26419180`, branch `br-soft-butterfly-acdoq98y`, database `neondb`.

Consulta executada:
```sql
SELECT to_jsonb(m) AS migration_row
FROM public.schema_migrations m
WHERE to_jsonb(m)::text ILIKE '%0121%'
ORDER BY to_jsonb(m)::text;
```

Resultado observado:
- `0121_operational_control_plane.sql` — aplicado em `2026-11-14T12:08:31.950233+00:00`.
- `0121_perf_busca_trigram_e_listagens.sql` — aplicado em `2026-11-14T14:20:01.890146+00:00`.

Ambas as identidades antigas existem em produção. Portanto, rename simples está proibido; reconciliação aditiva é necessária.

## 2. Correção implementada no código

1. `db/migrations/0143_reconciliar_identidade_0121_perf.sql` copia o `aplicado_em` do registro antigo para `0144_perf_busca_trigram_e_listagens.sql`, usando `ON CONFLICT DO NOTHING`.
2. O arquivo de performance foi renomeado de `0121_perf_busca_trigram_e_listagens.sql` para `0144_perf_busca_trigram_e_listagens.sql`; o conteúdo do DDL foi preservado.
3. A ordem lexical garante que 0143 execute antes de 0144. Em bancos que já aplicaram o nome antigo, 0144 já estará registrado e será ignorado. Em bancos que nunca aplicaram a migration, 0143 não cria alias e 0144 executa normalmente.
4. O registro antigo permanece no ledger como trilha histórica; nenhum registro é apagado ou reescrito.
5. `scripts/migrations-identidade.ts` mantém o alias histórico explícito e exige prefixos únicos e contíguos. Qualquer duplicidade nova continua P0.

## 3. Matriz de comportamento

| Estado do banco | Comportamento esperado |
|---|---|
| Banco novo | 0143 não encontra o nome antigo; 0144 executa o DDL uma vez |
| Banco legado sem a migration de performance | 0143 não cria alias; 0144 executa o DDL uma vez |
| Banco de produção com o nome antigo aplicado | 0143 copia o timestamp para 0144; runner ignora 0144; DDL não é reaplicado |
| Reboot após qualquer cenário | Nenhuma migration é reaplicada |

## 4. Testes obrigatórios

`server/test/pg/prod-db-04-identidade-migrations.test.ts` cobre os três cenários acima em PostgreSQL real, incluindo igualdade do timestamp antigo e novo para provar que 0144 não executou novamente.

`server/test/migrations-identidade.test.ts` prova:
- cadeia real sem duplicidades ou buracos;
- alias antigo → novo presente e arquivo antigo ausente;
- duplicidade nova continua P0;
- buraco e nome inválido continuam P0.

## 5. Limites operacionais

- A consulta de produção foi somente leitura.
- Nenhuma migration foi aplicada ao Neon.
- Nenhum dado de negócio foi alterado.
- A migration 0143 será executada apenas quando uma release aprovada chegar ao banco; a PR não altera a produção por si só.

## 6. Critério de aceite

- Prefixos únicos e sequência contígua no repositório.
- Identidade antiga preservada no ledger e nova identidade reconciliada sem reaplicação.
- Banco novo, legado sem perf e produção com perf cobertos por testes PostgreSQL reais.
- Nenhuma alteração destrutiva ou DDL/DML executado em produção nesta auditoria.
