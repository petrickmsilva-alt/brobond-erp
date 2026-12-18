// Utilitários compartilhados (evita duplicação entre módulos).
// Antes de usar Math.round direto em itens.ts, producao.ts, services.ts e memdb.ts,
// importe daqui para manter consistência.

// Regras puras compartilhadas com os módulos de domínio.
export { round2, somaMoeda } from '../../packages/domain/src/numeros';

/** Arredonda para 3 casas decimais (quantidades de insumo). */
export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Arredonda em 4 casas, metade para LONGE do zero — idêntico ao ROUND(x, 4) do
 * Postgres. Fonte única desde a auditoria de duplicidades de 2026-12-18:
 * `negocios.ts` (motor financeiro, testado em `negocios.test.ts`) e
 * `aiPlatform.ts` (scores) importam daqui.
 */
export function round4(n: number): number {
  const sinal = n < 0 ? -1 : 1;
  return (sinal * Math.round(Math.abs(n) * 10000)) / 10000;
}

/** Formata valor monetário em pt-BR. */
export function formatMoney(n: number): string {
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Formata número em pt-BR. */
export function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

/** Gera token aleatório seguro (hex). */
export function generateToken(bytes = 24): string {
  const { randomBytes } = require('node:crypto');
  return randomBytes(bytes).toString('hex');
}

/** Verifica se um valor é "vazio" (null, undefined, string em branco). */
export function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/** Converte "1.234,56" / "1234.56" / 1234.56 em número. */
export function parseNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim().replace(/\s|R\$|%/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Sleep simples (para retries, delays). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Trunca string com sufixo. */
export function truncate(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 3) + '...';
}

/**
 * Normaliza um valor de data para o dia civil `AAAA-MM-DD`.
 *
 * O Postgres entrega TIMESTAMPTZ como `Date`; `String(date).slice(0, 10)` produz
 * `"Wed Oct 11"` — e uma comparação lexicográfica de período passa a DESCARTAR
 * linhas reais (comparar `"Wed Oct 1"` com `"2026-10-11"` é comparar letra com
 * dígito). Aceita `Date`, string ISO (com ou sem hora) e string que `new Date`
 * entenda; devolve `''` para vazio/inválido, para quem chamou decidir o fallback.
 *
 * Esta é a ÚNICA implementação: `relatorios.ts`, `financeiro.ts`, `comissoes.ts`,
 * `extrato.ts`, `listasPreco.ts`, `propostas.ts` e `export.ts` usam esta função
 * (P1-13 — auditoria independente de 2026-10-11; antes havia cinco cópias, quatro
 * delas erradas para valores vindos do banco).
 */
export function diaISO(valor: unknown): string {
  if (valor === null || valor === undefined) return '';
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? '' : valor.toISOString().slice(0, 10);
  const texto = String(valor).trim();
  if (!texto) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(texto)) return texto.slice(0, 10);
  const parsed = new Date(texto);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
}
