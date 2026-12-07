/**
 * Regras puras brasileiras compartilhadas pelo cliente e pela API.
 *
 * Este módulo contém somente normalização e validação matemática canônica.
 * Máscaras, mensagens de UX, regras de cadastro e contratos HTTP permanecem
 * nas respectivas camadas. O servidor continua revalidando toda entrada.
 */

/** Mantém apenas dígitos ASCII. */
export function somenteDigitos(valor: unknown): string {
  return String(valor ?? '').replace(/\D/g, '');
}

function digitoModulo11(digitos: number[], pesos: number[]): number {
  const soma = digitos.reduce((acc, digito, indice) => acc + digito * pesos[indice], 0);
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

/** Valida CPF por comprimento, dígitos verificadores e rejeição de sequências repetidas. */
export function cpfValido(valor: unknown): boolean {
  const cpf = somenteDigitos(valor);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digitos = cpf.split('').map(Number);
  if (digitoModulo11(digitos.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]) !== digitos[9]) return false;
  return digitoModulo11(digitos.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === digitos[10];
}

/** Valida CNPJ por comprimento, dígitos verificadores e rejeição de sequências repetidas. */
export function cnpjValido(valor: unknown): boolean {
  const cnpj = somenteDigitos(valor);
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
  const digitos = cnpj.split('').map(Number);
  if (digitoModulo11(digitos.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) !== digitos[12]) return false;
  return digitoModulo11(digitos.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === digitos[13];
}

/** DDDs brasileiros válidos (67 códigos). */
export const DDDS_BRASIL: ReadonlySet<string> = new Set([
  '11', '12', '13', '14', '15', '16', '17', '18', '19',
  '21', '22', '24', '27', '28',
  '31', '32', '33', '34', '35', '37', '38',
  '41', '42', '43', '44', '45', '46', '47', '48', '49',
  '51', '53', '54', '55',
  '61', '62', '63', '64', '65', '66', '67', '68', '69',
  '71', '73', '74', '75', '77', '79',
  '81', '82', '83', '84', '85', '86', '87', '88', '89',
  '91', '92', '93', '94', '95', '96', '97', '98', '99',
]);

/** Telefone brasileiro válido, normalizado para DDD+número (10–11 dígitos). */
export function telefoneBrasileiro(valor: unknown): string | null {
  const digitos = somenteDigitos(valor);
  const comDdi55 = digitos.length >= 12 && digitos.length <= 13 && digitos.startsWith('55');
  const local = comDdi55 ? digitos.slice(2) : digitos;
  if (local.length !== 10 && local.length !== 11) return null;
  if (!DDDS_BRASIL.has(local.slice(0, 2))) return null;
  const inicio = local[2];
  if (local.length === 11 && inicio !== '9') return null;
  if (local.length === 10 && !'2345'.includes(inicio)) return null;
  return local;
}

/**
 * Telefone canônico:
 * - Brasil: DDD+número, removendo DDI 55 explícito;
 * - internacional: dígitos com DDI, somente quando informado com "+".
 */
export function telefoneNormalizado(valor: unknown): string | null {
  const texto = String(valor ?? '').trim();
  if (!texto) return null;
  const brasileiro = telefoneBrasileiro(texto);
  if (brasileiro) return brasileiro;
  const digitos = somenteDigitos(texto);
  const comDdi55 = digitos.length >= 12 && digitos.length <= 13 && digitos.startsWith('55');
  if (!comDdi55 && texto.startsWith('+') && digitos.length >= 8 && digitos.length <= 15) return digitos;
  return null;
}

/** Unidades federativas brasileiras — fonte única para cliente e servidor. */
export const UFS_BRASIL = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

export type UF = (typeof UFS_BRASIL)[number];

/** Valida UF brasileira; aceita espaços externos e letras minúsculas. */
export function ufValida(valor: unknown): boolean {
  return (UFS_BRASIL as readonly string[]).includes(String(valor ?? '').trim().toUpperCase());
}
