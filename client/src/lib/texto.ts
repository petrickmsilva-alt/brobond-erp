/** Normaliza texto para comparação em buscas, ignorando caixa e acentos. */
export function normalizarTextoBusca(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
