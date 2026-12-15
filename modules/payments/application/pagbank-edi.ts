import { HttpError } from '../../../server/src/errors';
import type { ProviderContext } from '../providers/payment-provider';

export type PagBankEdiMovement = 'transactional' | 'financial' | 'cashouts' | 'balances';
export type PagBankEdiPage = { validated: boolean; details: Record<string, unknown>[]; totalPages: number; totalElements: number };

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * PagBank EDI is a live financial-data API (no sandbox). Every page must carry
 * VALIDADO=true before the day can be consumed. The caller must never post
 * reports derived from an unvalidated day.
 */
export async function fetchPagBankEdiDay(
  ctx: ProviderContext,
  date: string,
  movement: PagBankEdiMovement,
  fetcher: typeof fetch = fetch
): Promise<PagBankEdiPage> {
  const user = ctx.credentials.edi_user?.trim();
  const token = ctx.credentials.edi_token?.trim();
  if (!user || !/^\d{5,20}$/.test(user) || !token || token.length > 512)
    throw new HttpError(503, 'Credencial dedicada da API EDI PagBank não configurada.');
  if (!validDate(date) || !['transactional', 'financial', 'cashouts', 'balances'].includes(movement))
    throw new HttpError(400, 'Data ou tipo de movimento EDI inválido.');

  const authorization = 'Basic ' + Buffer.from(user + ':' + token, 'utf8').toString('base64');
  const details: Record<string, unknown>[] = [];
  let totalPages = 1;
  let totalElements = 0;
  let validated = true;
  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
    if (pageNumber > 100) throw new HttpError(502, 'PagBank EDI excedeu o limite seguro de paginação.');
    let response: Response;
    try {
      response = await fetcher(
        `https://edi.api.pagbank.com.br/movement/v3.00/${movement}/${date}?pageNumber=${pageNumber}&pageSize=1000`,
        { method: 'GET', headers: { Authorization: authorization, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }
      );
    } catch {
      throw new HttpError(502, 'Falha de comunicação com a API EDI PagBank.');
    }
    if (!response.ok) throw new HttpError(response.status === 401 ? 503 : 502,
      response.status === 401 ? 'Credencial da API EDI PagBank recusada.' : 'API EDI PagBank indisponível.');
    const validationHeader = response.headers.get('VALIDADO');
    if (validationHeader == null || !['true', 'false'].includes(validationHeader.trim().toLowerCase()))
      throw new HttpError(502, 'Resposta EDI sem cabeçalho VALIDADO verificável.');
    if (validationHeader.trim().toLowerCase() !== 'true') validated = false;
    const body = await response.json().catch(() => null) as { detalhes?: unknown; pagination?: { totalPages?: unknown; totalElements?: unknown } } | null;
    if (!body || !Array.isArray(body.detalhes) || !body.pagination ||
        !Number.isSafeInteger(body.pagination.totalPages) || Number(body.pagination.totalPages) < 1 ||
        !Number.isSafeInteger(body.pagination.totalElements) || Number(body.pagination.totalElements) < 0)
      throw new HttpError(502, 'Estrutura de paginação EDI inválida.');
    if (pageNumber === 1) {
      totalPages = Number(body.pagination.totalPages);
      totalElements = Number(body.pagination.totalElements);
    } else if (Number(body.pagination.totalPages) !== totalPages || Number(body.pagination.totalElements) !== totalElements) {
      throw new HttpError(409, 'Paginação EDI mudou durante a coleta; repita a consulta.');
    }
    if (body.detalhes.some((item) => !item || typeof item !== 'object' || Array.isArray(item)))
      throw new HttpError(502, 'Registro EDI inválido.');
    details.push(...body.detalhes as Record<string, unknown>[]);
    if (details.length > 100_000) throw new HttpError(502, 'Volume EDI excede o limite seguro de coleta.');
  }
  if (details.length !== totalElements) throw new HttpError(502, 'Coleta EDI incompleta: total de registros divergente.');
  if (!validated) throw new HttpError(409, 'Extrato EDI ainda não está VALIDADO; nenhum dado foi importado.');
  return { validated, details, totalPages, totalElements };
}

const cents = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) return null;
  const result = Math.round(n * 100);
  return Number.isSafeInteger(result) ? result : null;
};
const optionalCents = (value: unknown): number | null =>
  value === undefined || value === null || value === '' ? 0 : cents(value);

/**
 * Build import candidates only when the financial EDI record reconciles
 * arithmetically and its transaction reference is unambiguous. Unknown event
 * types, anticipation charges, duplicate transaction ids and non-matching URs
 * are rejected rather than silently classified as fees or revenue.
 */
export function buildPagBankPayoutCandidates(
  financial: Record<string, unknown>[],
  cashouts: Record<string, unknown>[],
  date: string
): Record<string, unknown>[] {
  if (!validDate(date)) throw new HttpError(400, 'Data de liquidação inválida.');
  const groups = new Map<string, { payoutDate: string; net: number; urs: Set<string>; invalid: boolean }>();
  for (const cashout of cashouts) {
    const payoutReference = String(cashout.codigo_cashout || '').trim();
    if (!payoutReference) continue;
    const ur = String(cashout.codigo_ur || '').trim();
    const payoutDate = String(cashout.data_cashout || date).slice(0, 10);
    const amount = cents(cashout.valor_cashout);
    const group = groups.get(payoutReference) || { payoutDate, net: 0, urs: new Set<string>(), invalid: false };
    if (!ur || amount == null || amount <= 0 || !validDate(payoutDate) ||
        group.payoutDate !== payoutDate || !Number.isSafeInteger(group.net + amount)) {
      group.invalid = true;
      groups.set(payoutReference, group);
      continue;
    }
    group.net += amount;
    group.urs.add(ur);
    groups.set(payoutReference, group);
  }
  const financialByUr = new Map<string, Record<string, unknown>[]>();
  for (const row of financial) {
    const ur = String(row.codigo_ur || '').trim(); if (!ur) continue;
    const bucket = financialByUr.get(ur) || []; bucket.push(row); financialByUr.set(ur, bucket);
  }
  const candidates: Record<string, unknown>[] = [];
  for (const [payoutReference, group] of groups) {
    if (group.invalid) continue;
    const rows = [...group.urs].flatMap((ur) => financialByUr.get(ur) || []);
    if (!rows.length) continue;
    const seen = new Set<string>();
    const transactions: Record<string, unknown>[] = [];
    let unsupported = false;
    for (const row of rows) {
      if (String(row.tipo_evento || '').trim().padStart(2, '0') !== '01') { unsupported = true; break; }
      const reference = String(row.codigo_transacao || '').trim();
      const candidates = [...new Set([
        row.codigo_transacao, row.tid, row.nsu, row.tx_id, row.codigo_autorizacao,
      ].filter((value) => (typeof value === 'string' || typeof value === 'number') &&
        String(value).trim().length >= 3 && String(value).trim().length <= 160)
        .map((value) => String(value).trim()))];
      const gross = cents(row.valor_original_transacao);
      const providerFee = cents(row.taxa_intermediacao);
      const gatewayFee = optionalCents(row.tarifa_intermediacao);
      const installmentFee = optionalCents(row.taxa_parcela_vendedor);
      const anticipationFee = optionalCents(row.taxa_antecipacao);
      const boletoFee = optionalCents(row.tarifa_boleto_vendedor);
      const issuerFee = optionalCents(row.taxa_emissor);
      const net = cents(anticipationFee && anticipationFee > 0 ? row.valor_liquido_antecipacao : row.valor_liquido_transacao);
      if (!reference || seen.has(reference) || gross == null || providerFee == null || gatewayFee == null ||
          installmentFee == null || anticipationFee == null || boletoFee == null || issuerFee == null || net == null ||
          gross - providerFee - gatewayFee - installmentFee - anticipationFee - boletoFee - issuerFee !== net) {
        unsupported = true; break;
      }
      seen.add(reference);
      transactions.push({
        provider_reference: reference, provider_reference_candidates: candidates,
        gross_amount: gross, provider_fee: providerFee, gateway_fee: gatewayFee,
        installment_fee: installmentFee, antifraud_fee: 0, anticipation_fee: anticipationFee,
        boleto_fee: boletoFee, issuer_fee: issuerFee, refund_amount: 0,
        chargeback_amount: 0, net_amount: net,
      });
    }
    const aliasFrequency = new Map<string, number>();
    for (const transaction of transactions) {
      for (const candidate of transaction.provider_reference_candidates as string[])
        aliasFrequency.set(candidate, (aliasFrequency.get(candidate) || 0) + 1);
    }
    const uniqueTransactions = transactions.map((transaction) => ({
      ...transaction,
      provider_reference_candidates: (transaction.provider_reference_candidates as string[]).filter((candidate) => aliasFrequency.get(candidate) === 1),
    }));
    const sum = uniqueTransactions.reduce((total, row) => total + Number((row as Record<string, unknown>).net_amount), 0);
    if (unsupported || !uniqueTransactions.length || sum !== group.net) continue;
    candidates.push({
      provider: 'PAGBANK', payout_reference: payoutReference, settlement_date: group.payoutDate,
      currency: 'BRL', net_amount: group.net, transactions: uniqueTransactions,
    });
  }
  return candidates;
}
