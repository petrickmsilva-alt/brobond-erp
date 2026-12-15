// ============================================================================
// MIGRATIONS — IDENTIDADE E SEQUÊNCIA (fonte única de critério)
// ----------------------------------------------------------------------------
// O runner (server/src/db.ts, aplicarMigrationsVersionadas) usa:
//   • identidade = NOME COMPLETO do arquivo (PRIMARY KEY em schema_migrations);
//   • ordem = lexical sobre o nome inteiro;
//   • registro = INSERT transacional do nome completo.
//
// A colisão histórica de prefixo 0121 foi reconciliada com evidência READ-ONLY
// do banco de produção em 2026-12-15:
//   • 0121_operational_control_plane.sql estava aplicado;
//   • 0121_perf_busca_trigram_e_listagens.sql também estava aplicado;
//   • 0143_reconciliar_identidade_0121_perf.sql copia o aplicado_em antigo para
//     0144_perf_busca_trigram_e_listagens.sql antes do runner chegar a 0144;
//   • o arquivo de performance foi renomeado para 0144, sem reexecutar seu DDL.
//
// Critério:
//   1. identidade continua sendo o nome completo — prefixo é ORDENAÇÃO, não chave;
//   2. prefixos distintos formam sequência contígua a partir de 0001;
//   3. QUALQUER prefixo duplicado é P0; não há exceções silenciosas;
//   4. aliases históricos permanecem explícitos e cobertos por teste PG.
// ============================================================================

/**
 * Alias de identidade de uma migration histórica renomeada após consulta
 * READ-ONLY do schema_migrations do banco de produção.
 *
 * A migration 0143 preserva o timestamp antigo e registra o nome novo antes
 * de o runner chegar ao arquivo 0144. O registro antigo é mantido para
 * auditoria; o runner ignora entradas do ledger que não existem mais no disco.
 */
export const MIGRATION_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  '0121_perf_busca_trigram_e_listagens.sql': '0144_perf_busca_trigram_e_listagens.sql',
});

export type AchadoSequencia = {
  id: 'MIGRATION_NOME' | 'MIGRATION_SEQUENCIA' | 'MIGRATION_PREFIXO_DUPLICADO';
  severidade: 'P0';
  mensagem: string;
};

/**
 * Audita a cadeia de migrations pelo MESMO modelo de identidade do runner.
 * `nomes` deve ser a lista de arquivos .sql do diretório (a função ordena
 * lexicalmente, como o runner). Função PURA — testável sem banco.
 */
export function auditarSequenciaMigrations(nomes: readonly string[]): AchadoSequencia[] {
  const achados: AchadoSequencia[] = [];
  const ordenados = [...nomes].sort();

  // 1) Todo arquivo precisa de prefixo numérico de 4 dígitos + separador.
  const comPrefixo: Array<{ arquivo: string; prefixo: string }> = [];
  for (const arquivo of ordenados) {
    const m = /^(\d{4})_/.exec(arquivo);
    if (!m) {
      achados.push({ id: 'MIGRATION_NOME', severidade: 'P0', mensagem: `Migration sem prefixo numérico de 4 dígitos: ${arquivo}` });
      continue;
    }
    comPrefixo.push({ arquivo, prefixo: m[1] });
  }

  // 2) Agrupa por prefixo (a ordem lexical dos nomes já é a ordem do runner).
  const porPrefixo = new Map<string, string[]>();
  for (const { arquivo, prefixo } of comPrefixo) {
    const lista = porPrefixo.get(prefixo) ?? [];
    lista.push(arquivo);
    porPrefixo.set(prefixo, lista);
  }

  // 3) Prefixos distintos precisam ser contíguos a partir de 0001.
  const prefixos = [...porPrefixo.keys()].sort();
  prefixos.forEach((prefixo, indice) => {
    const esperado = String(indice + 1).padStart(4, '0');
    if (prefixo !== esperado) {
      achados.push({
        id: 'MIGRATION_SEQUENCIA',
        severidade: 'P0',
        mensagem: `Sequência de prefixos quebrada: ${prefixo} (esperado ${esperado}); arquivos: ${porPrefixo.get(prefixo)!.join(', ')}`,
      });
    }
  });

  // 4) Duplicidade de prefixo é sempre P0. Renames históricos usam alias
  //    aditivo no ledger e devem resultar em prefixos únicos no disco.
  for (const [prefixo, arquivos] of porPrefixo) {
    if (arquivos.length < 2) continue;
    achados.push({
      id: 'MIGRATION_PREFIXO_DUPLICADO',
      severidade: 'P0',
      mensagem:
        `Prefixo ${prefixo} duplicado: ${arquivos.join(', ')}. ` +
        'Escolha o próximo prefixo livre e reconcilie schema_migrations antes de renomear arquivo já enviado.',
    });
  }

  return achados;
}
