/** Arredondamento simples para duas casas decimais. Regras comerciais especiais ficam nos seus domínios. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Soma valores monetários em centavos inteiros e devolve reais arredondados. */
export function somaMoeda(vals: number[]): number {
  let centavos = 0;
  for (const v of vals) centavos += Math.round((Number(v) || 0) * 100);
  return centavos / 100;
}
