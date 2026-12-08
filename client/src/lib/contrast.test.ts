import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// O Vitest executa módulos por URL virtual (não necessariamente file://).
// Resolver pelo diretório de trabalho do monorepo evita ERR_INVALID_URL_SCHEME.
const css = readFileSync(resolve(process.cwd(), 'client/src/index.css'), 'utf8');

function token(nome: string): [number, number, number] {
  const match = css.match(new RegExp(`--${nome}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)`));
  if (!match) throw new Error(`Token CSS ausente: --${nome}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function luminancia(rgb: [number, number, number]): number {
  const linear = rgb.map((canal) => {
    const valor = canal / 255;
    return valor <= 0.04045 ? valor / 12.92 : ((valor + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contraste(a: [number, number, number], b: [number, number, number]): number {
  const [claro, escuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (claro + 0.05) / (escuro + 0.05);
}

describe('contraste do design system BROBOND', () => {
  it('mantém o CTA âmbar em WCAG AA nos estados normal, hover e pressed', () => {
    const bloco = css.match(/\.btn-accent\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(bloco).toContain('bg-brand-500');
    expect(bloco).toContain('text-navy-950');
    expect(bloco).toContain('hover:bg-brand-400');
    expect(bloco).toContain('active:bg-brand-700');
    expect(bloco).toContain('active:text-white');

    const branco: [number, number, number] = [255, 255, 255];
    const navy950 = token('navy-950');
    expect(contraste(token('brand-500'), navy950)).toBeGreaterThanOrEqual(4.5);
    expect(contraste(token('brand-400'), navy950)).toBeGreaterThanOrEqual(4.5);
    expect(contraste(token('brand-700'), branco)).toBeGreaterThanOrEqual(4.5);
  });
});
