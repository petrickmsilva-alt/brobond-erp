import { cnpjValido, cpfValido, DDDS_BRASIL, somenteDigitos, telefoneBrasileiro, telefoneNormalizado } from '../../packages/domain/src/brasil';
export { cnpjValido, cpfValido, DDDS_BRASIL, telefoneBrasileiro, telefoneNormalizado };

// ============================================================================
// CPF / CNPJ — validação MATEMÁTICA (dígitos verificadores), não só formato.
//
// "Tem 11 dígitos" não é validar CPF: 111.111.111-11 tem 11 dígitos e é
// inválido. A SEFAZ rejeita a NF-e com destinatário de documento inválido, e
// descobrir isso na hora de faturar é caro. Validamos no cadastro.
//
// A normalização guarda apenas os dígitos: é assim que o documento viaja no
// XML da NF-e e é assim que buscas e índices de duplicidade funcionam.
// ============================================================================

/** Mantém apenas dígitos; implementação compartilhada com o cliente. */
export function apenasDigitos(v: unknown): string {
  return somenteDigitos(v);
}

export type TipoDocumento = 'cpf' | 'cnpj' | null;

/** Identifica o documento pelo comprimento (quando válido). */
export function tipoDocumento(valor: unknown): TipoDocumento {
  const d = apenasDigitos(valor);
  if (d.length === 11) return 'cpf';
  if (d.length === 14) return 'cnpj';
  return null;
}

/** CPF ou CNPJ — aceita qualquer um dos dois. */
export function documentoValido(valor: unknown): boolean {
  const tipo = tipoDocumento(valor);
  if (tipo === 'cpf') return cpfValido(valor);
  if (tipo === 'cnpj') return cnpjValido(valor);
  return false;
}

/**
 * Valida e devolve a mensagem de erro (ou null).
 * `aceita` restringe o tipo quando o campo só admite um deles.
 */
export function erroDocumento(valor: unknown, aceita: 'cpf' | 'cnpj' | 'ambos' = 'ambos'): string | null {
  const texto = String(valor ?? '').trim();
  const d = apenasDigitos(valor);
  if (!d) {
    // Digitou algo sem nenhum dígito (letras, pontuação solta): não é vazio válido.
    return texto ? 'Documento inválido — informe apenas os números do CPF ou CNPJ.' : null;
  }

  if (aceita === 'cpf') return cpfValido(d) ? null : 'CPF inválido.';
  if (aceita === 'cnpj') return cnpjValido(d) ? null : 'CNPJ inválido.';

  const tipo = tipoDocumento(d);
  if (tipo === null) return 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)';
  if (tipo === 'cpf' && !cpfValido(d)) return 'CPF inválido.';
  if (tipo === 'cnpj' && !cnpjValido(d)) return 'CNPJ inválido.';
  return null;
}

/** Máscara de exibição: 000.000.000-00 / 00.000.000/0000-00. */
export function formatarDocumento(valor: unknown): string {
  const d = apenasDigitos(valor);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return String(valor ?? '');
}

/**
 * CEP normalizado (8 dígitos) ou null.
 * Usado pelo cadastro e pelo serviço de busca de endereço (cep.ts).
 */
export function cepNormalizado(valor: unknown): string | null {
  const d = apenasDigitos(valor);
  return d.length === 8 ? d : null;
}

/** UFs brasileiras — usadas na validação de endereço e nas regras fiscais. */
export const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

export type UF = (typeof UFS)[number];

export function ufValida(valor: unknown): boolean {
  return (UFS as readonly string[]).includes(String(valor ?? '').trim().toUpperCase());
}

// ----------------------------------------------------------------------------
// TELEFONE — celular e fixo brasileiros, com tratamento profissional.
//
// Entrada aceita: "+55 (62) 99999-9999", "(62) 99999-9999", "62999999999",
// "55 62 99999-9999" — com ou sem pontuação. Guardamos SEM máscara, no formato
// canônico DDD+número (10–11 dígitos), que é o que a NF-e (fone do destinatário)
// e o link de WhatsApp precisam. A exibição "+55 (62) 99999-9999" é da UI.
//
// DDDs válidos do Brasil (67 códigos). Telefones internacionais (prefixo "+"
// e DDI diferente de 55) passam como dígitos com DDI — clientes estrangeiros
// também têm direito a telefone.
// ----------------------------------------------------------------------------

export const MSG_TELEFONE_INVALIDO = 'Telefone inválido. Use DDD + número (ex.: (62) 99999-9999).';

/** Mensagem de erro do telefone (null quando válido ou vazio). */
export function erroTelefone(valor: unknown): string | null {
  const texto = String(valor ?? '').trim();
  if (!texto) return null; // vazio é tratado pela obrigatoriedade do campo
  return telefoneNormalizado(texto) === null ? MSG_TELEFONE_INVALIDO : null;
}

/**
 * Exibição brasileira: +55 (62) 99999-9999 / +55 (62) 3333-4444.
 * Valores internacionais e legados não reconhecidos saem como digitados.
 */
export function formatarTelefone(valor: unknown): string {
  const texto = String(valor ?? '').trim();
  if (!texto) return '';
  const br = telefoneBrasileiro(texto);
  if (br) {
    const ddd = br.slice(0, 2);
    const numero = br.slice(2);
    return numero.length === 9
      ? `+55 (${ddd}) ${numero.slice(0, 5)}-${numero.slice(5)}`
      : `+55 (${ddd}) ${numero.slice(0, 4)}-${numero.slice(4)}`;
  }
  const d = apenasDigitos(texto);
  if (texto.startsWith('+') && d.length >= 8 && d.length <= 15) return `+${d}`;
  return texto;
}
