/** Arredondamento simples para duas casas decimais. Regras comerciais especiais ficam nos seus domínios. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
