import { describe, expect, it } from 'vitest';
import { normalizarTextoBusca } from './texto';

describe('normalizarTextoBusca', () => {
  it('remove acentos, ignora caixa e remove espaços nas bordas', () => {
    expect(normalizarTextoBusca('  AÇÃO  ')).toBe('acao');
  });

  it('normaliza caracteres acentuados em forma Unicode decomposta', () => {
    expect(normalizarTextoBusca('Cafe\u0301')).toBe('cafe');
  });

  it('preserva espaços internos e pontuação', () => {
    expect(normalizarTextoBusca('  Nota Fiscal - 2026  ')).toBe('nota fiscal - 2026');
  });

  it('retorna string vazia para entrada vazia ou composta apenas por espaços', () => {
    expect(normalizarTextoBusca('')).toBe('');
    expect(normalizarTextoBusca('   ')).toBe('');
  });
});
