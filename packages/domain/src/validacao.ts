/**
 * Validações puras e independentes de interface/infraestrutura.
 * Cliente e servidor compartilham esta regra; mensagens e obrigatoriedade
 * continuam sob responsabilidade de cada camada.
 */
export function emailValido(valor: unknown): boolean {
  const email = String(valor ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
