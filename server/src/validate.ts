import { HttpError } from './errors';
import type { Field, Resource } from './resources';
import { writableFields } from './resources';
import { apenasDigitos, erroDocumento, erroTelefone, telefoneNormalizado, ufValida } from './documentos';
import { erroGtin } from './ean';
import { emailValido } from '../../packages/domain/src/validacao';
export { emailValido };

function isBlank(v: unknown): boolean {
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

function parseBoolean(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'sim', 's', 'on', 'yes'].includes(s)) return true;
    if (['false', '0', 'nao', 'não', 'n', 'off', 'no'].includes(s)) return false;
  }
  return null;
}

/** Valida e normaliza um único campo. Retorna [valor, erro]. */
function coerce(f: Field, raw: unknown): [unknown, string | null] {
  if (isBlank(raw)) return [null, null];

  switch (f.type) {
    case 'text':
    case 'textarea': {
      const s = String(raw).trim();
      if (f.maxLength && s.length > f.maxLength) return [s, `Máximo de ${f.maxLength} caracteres`];
      if (f.pattern && !new RegExp(f.pattern).test(s)) return [s, f.patternMessage || 'Formato inválido'];
      // GTIN/EAN: a forma passou no pattern; o dígito verificador GS1 é
      // conferido aqui (ean.ts). Sem isto, um EAN digitado com um dígito
      // trocado era aceito e bipava outro produto no caixa/etiqueta.
      if (f.gtin) {
        const erro = erroGtin(s);
        if (erro) return [s, erro];
      }
      return [s, null];
    }
    case 'phone': {
      // Telefone brasileiro: valida DDD + número e guarda SEM máscara — é o
      // formato que o wa.me e a NF-e (DDD+fone) consumem. A exibição com +55
      // é responsabilidade da UI; o banco guarda o valor canônico.
      const s = String(raw).trim();
      const erro = erroTelefone(s);
      if (erro) return [s, erro];
      return [telefoneNormalizado(s), null];
    }
    case 'document': {
      // CPF/CNPJ com DÍGITO VERIFICADOR conferido — e normalizado para só
      // dígitos, que é como o documento entra no XML da NF-e e nos índices.
      const s = String(raw).trim();
      if (f.pattern && !new RegExp(f.pattern).test(s)) return [s, f.patternMessage || 'Formato inválido'];
      const erro = erroDocumento(s, f.documento || 'ambos');
      if (erro) return [s, erro];
      const digitos = apenasDigitos(s);
      return [digitos === '' ? null : digitos, null];
    }
    case 'uf': {
      const s = String(raw).trim().toUpperCase();
      if (!ufValida(s)) return [s, 'UF inválida (ex.: SP, MG, RS)'];
      return [s, null];
    }
    case 'cep': {
      const d = apenasDigitos(raw);
      if (d.length !== 8) return [String(raw).trim(), 'CEP inválido (8 dígitos)'];
      return [d, null];
    }
    case 'color': {
      let s = String(raw).trim().toUpperCase();
      if (s && !s.startsWith('#')) s = `#${s}`;
      if (/^#[0-9A-F]{3}$/.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
      if (!/^#[0-9A-F]{6}$/.test(s)) return [s, 'Informe a cor em hexadecimal (ex.: #1F3A5F)'];
      return [s, null];
    }
    case 'images':
      return [null, null];
    case 'email': {
      const s = String(raw).trim().toLowerCase();
      if (!emailValido(s)) return [s, 'E-mail inválido'];
      if (f.maxLength && s.length > f.maxLength) return [s, `Máximo de ${f.maxLength} caracteres`];
      return [s, null];
    }
    case 'password': {
      const s = String(raw);
      if (f.min && s.length < f.min) return [s, `Mínimo de ${f.min} caracteres`];
      return [s, null];
    }
    case 'integer':
    case 'ref': {
      const n = parseNumber(raw);
      if (n === null || !Number.isInteger(n)) return [raw, 'Informe um número inteiro'];
      if (f.min !== undefined && n < f.min) return [n, `Mínimo: ${f.min}`];
      if (f.max !== undefined && n > f.max) return [n, `Máximo: ${f.max}`];
      return [n, null];
    }
    case 'multiref': {
      if (raw === null || raw === undefined) return [[], null];
      if (!Array.isArray(raw)) return [raw, 'Informe uma lista de itens'];
      const ids: number[] = [];
      for (const it of raw) {
        const n = parseNumber(it);
        if (n === null || !Number.isInteger(n)) return [raw, 'Item inválido na lista'];
        ids.push(n);
      }
      return [ids, null];
    }
    case 'number':
    case 'money':
    case 'percent': {
      const n = parseNumber(raw);
      if (n === null) return [raw, 'Informe um número válido'];
      if (f.min !== undefined && n < f.min) return [n, `Mínimo: ${f.min}`];
      if (f.max !== undefined && n > f.max) return [n, `Máximo: ${f.max}`];
      return [Math.round(n * 1000) / 1000, null];
    }
    case 'boolean': {
      const b = parseBoolean(raw);
      if (b === null) return [raw, 'Valor inválido'];
      return [b, null];
    }
    case 'date':
    case 'datetime': {
      const s = String(raw).trim();
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return [s, 'Data inválida'];
      // 'date' guarda só a parte da data (YYYY-MM-DD) para evitar fuso.
      return [f.type === 'date' ? s.slice(0, 10) : d.toISOString(), null];
    }
    case 'select': {
      const s = String(raw).trim();
      // Opções que vivem no BANCO (`optionsFrom`): a lista estática é só
      // semente/compatibilidade e NÃO pode ser a autoridade — validar contra
      // ela reintroduziria o bloqueio de "etapa nova não pode ser usada". A
      // validação de domínio (existe? é da empresa? do funil? está ativa?)
      // acontece no serviço, dentro da transação, com a lista real.
      if (f.optionsFrom) return [s, null];
      if (f.options && !f.options.some((o) => o.value === s)) return [s, 'Opção inválida'];
      return [s, null];
    }
    case 'json':
      // Coluna JSONB: o valor segue como objeto/lista; o store (pgstore)
      // serializa com JSON.stringify na gravação. Coagir para String aqui
      // escreveria "[object Object]" onde o banco espera JSON.
      return [raw, null];
    default:
      return [raw, null];
  }
}

export type ValidatedPayload = Record<string, unknown>;

/**
 * Valida o body de um POST/PUT contra a definição do recurso.
 * - mode 'create': aplica defaults e exige campos obrigatórios.
 * - mode 'update': valida apenas os campos enviados (PATCH semântico),
 *   mas não permite apagar um campo obrigatório.
 * Lança HttpError(400) com `fields` quando houver problemas.
 */
export function validatePayload(r: Resource, body: unknown, mode: 'create' | 'update'): ValidatedPayload {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Corpo da requisição inválido');
  }
  const input = body as Record<string, unknown>;
  const out: ValidatedPayload = {};
  const errors: Record<string, string> = {};

  for (const f of writableFields(r)) {
    const has = Object.prototype.hasOwnProperty.call(input, f.name);
    let raw = has ? input[f.name] : undefined;

    if (mode === 'create' && isBlank(raw) && f.default !== undefined) raw = f.default;

    const [value, err] = coerce(f, raw);
    if (err) {
      errors[f.name] = err;
      continue;
    }

    const required = f.required || (mode === 'create' && f.requiredOnCreate);
    const blankValue = value === null || value === undefined || (Array.isArray(value) && value.length === 0);
    if (blankValue) {
      if (required && (mode === 'create' || has)) {
        errors[f.name] = 'Campo obrigatório';
        continue;
      }
      if (mode === 'update' && !has) continue; // não enviado: mantém valor atual
      if (mode === 'create' && !has && f.type === 'password') continue;
    }

    out[f.name] = value;
  }

  if (Object.keys(errors).length) {
    const first = Object.values(errors)[0];
    throw new HttpError(400, `Verifique os campos: ${first}`, errors);
  }
  return out;
}

/**
 * Limpa um token vindo de um link de e-mail (convite / redefinição de senha).
 *
 * Clientes de e-mail e leitores de texto gostam de colar pontuação no fim do
 * endereço — "https://…/convite/abc.", "…/convite/abc)" (parêntese do próprio
 * parágrafo), quebra de linha em links longos. O token é sempre hex, então o
 * que sobra entre as bordas é lixo de transporte, não parte do segredo.
 * A comparação continua sendo por hash: nada aqui enfraquece a validação.
 */
const TOKEN_ESQUERDA = /^[\s<[{("'`]+/;
const TOKEN_DIREITA = /[\s>)\]}"'`.,;:!?]+$/;

export function limparToken(v: unknown): string {
  return String(v ?? '')
    .trim()
    .replace(TOKEN_ESQUERDA, '')
    .replace(TOKEN_DIREITA, '')
    .replace(/\/+$/, '')
    .trim();
}

/** Valida um id de rota. */
export function parseId(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'ID inválido');
  return n;
}
