-- Reconcile the historical 0121 performance migration identity before
-- renaming its file to the next free prefix (0144).
--
-- Production was inspected read-only on 2026-12-15 and contains:
--   0121_perf_busca_trigram_e_listagens.sql
-- Therefore preserve its applied_at timestamp under the new filename.
-- Databases that never applied the old migration get no alias here; the
-- renamed 0144 migration will execute normally on those databases.
INSERT INTO schema_migrations (id, aplicado_em)
SELECT '0144_perf_busca_trigram_e_listagens.sql', aplicado_em
  FROM schema_migrations
 WHERE id = '0121_perf_busca_trigram_e_listagens.sql'
ON CONFLICT (id) DO NOTHING;
