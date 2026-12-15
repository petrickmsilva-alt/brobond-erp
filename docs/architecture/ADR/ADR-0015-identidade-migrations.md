# ADR-0015 — Identidade de migrations e reconciliação da colisão 0121

* **Identificador:** ADR-0015
* **Status:** Aceita — reconciliação aditiva implementada e coberta por testes PostgreSQL
* **Data original:** 2026-11-14
* **Atualização:** 2026-12-15
* **Relacionados:** ADR-0011 (padrão de migrations), ADR-0003 (fonte canônica)

## Contexto

O runner (`server/src/db.ts`, `aplicarMigrationsVersionadas`) registra cada migration em `schema_migrations` com o nome completo do arquivo como PRIMARY KEY, aplica em ordem lexical e executa cada arquivo em transação própria.

Dois PRs paralelos criaram o prefixo 0121 duas vezes:
- `0121_operational_control_plane.sql`
- `0121_perf_busca_trigram_e_listagens.sql`

A colisão não quebrava o runner, mas violava a convenção de prefixo único e aparecia como aviso no gate.

## Evidência de produção

Consulta READ-ONLY em 2026-12-15 ao banco `neondb`, branch `br-soft-butterfly-acdoq98y`, confirmou ambos os registros:
- `0121_operational_control_plane.sql` aplicado em `2026-11-14T12:08:31.950233+00:00`.
- `0121_perf_busca_trigram_e_listagens.sql` aplicado em `2026-11-14T14:20:01.890146+00:00`.

## Decisão

1. **Identidade = nome completo.** Prefixo é convenção de ordenação, não chave.
2. **Não renomear migration já aplicada sem reconciliação.** O runner reaplicaria o DDL se encontrasse apenas o novo nome.
3. **Reconciliar antes do rename:** `0143_reconciliar_identidade_0121_perf.sql` copia o `aplicado_em` do nome antigo para `0144_perf_busca_trigram_e_listagens.sql` com `ON CONFLICT DO NOTHING`.
4. **Renomear o arquivo para 0144.** O DDL original permanece inalterado. Como 0143 vem antes de 0144, bancos que já aplicaram a migration antiga pulam o DDL; bancos sem o registro antigo aplicam 0144 normalmente.
5. **Preservar o ledger histórico.** O registro antigo não é apagado. O alias fica documentado em `scripts/migrations-identidade.ts`.
6. **Gate estrito:** prefixos duplicados e buracos são P0; nenhuma exceção de prefixo é silenciada.

## Testes

`server/test/pg/prod-db-04-identidade-migrations.test.ts` prova:
- banco novo aplica 0144 uma única vez e reboot não reaplica;
- banco legado sem 0121_perf executa 0144 normalmente;
- banco com 0121_perf aplicado preserva o timestamp no registro 0144, provando que o DDL não foi executado novamente.

## Consequências

- A sequência SQL volta a ter prefixos únicos e contíguos.
- O banco de produção mantém o registro antigo para auditoria e ganha a identidade nova sem reaplicação.
- Nenhuma alteração foi executada no banco de produção durante esta correção; a migration aditiva só roda após release aprovada.
