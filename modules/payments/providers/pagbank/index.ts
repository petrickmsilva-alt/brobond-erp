import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { GenericPaymentProvider } from '../generic';
import { capability, type PaymentInput, type PaymentResult, type ProviderContext } from '../payment-provider';
import { PaymentError } from '../../domain/payment';
import { providerRequest } from '../http';
function aliasesFromCharge(charge: any): string[] {
  const method = charge?.payment_method || {};
  const values = [
    charge?.id, charge?.reference_id, charge?.payment_response?.reference,
    method.card?.nsu, method.card?.tid, method.card?.authorization_code,
    method.boleto?.id,
  ];
  return [...new Set(values.filter((value): value is string =>
    typeof value === 'string' && value.length >= 3 && value.length <= 160 &&
    !Array.from(value).some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)
  ))];
}
function pdfWhitespace(code: number) { return code === 0 || code === 9 || code === 10 || code === 12 || code === 13 || code === 32; }
function pdfInteger(text: string, marker: string): number | null {
  const at = text.indexOf(marker); if (at < 0) return null;
  let i = at + marker.length; while (i < text.length && pdfWhitespace(text.charCodeAt(i))) i++;
  const start = i; while (i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
  if (i === start) return null;
  let next = i; while (next < text.length && pdfWhitespace(text.charCodeAt(next))) next++;
  if (text[next] === 'R') return null;
  const value = Number(text.slice(start, i)); return Number.isSafeInteger(value) ? value : null;
}
function pdfStreamAt(text: string, from: number) {
  let at = from;
  while ((at = text.indexOf('stream', at)) >= 0) {
    const before = at === 0 ? 10 : text.charCodeAt(at - 1); const after = text.charCodeAt(at + 6);
    if ((before === 10 || before === 13 || before === 32) && (after === 10 || after === 13)) return at;
    at += 6;
  }
  return -1;
}
function pdfTypeCount(text: string, type: 'Page' | 'Pages') {
  let count = 0; let cursor = 0;
  while ((cursor = text.indexOf('/Type', cursor)) >= 0) {
    let i = cursor + 5; while (i < text.length && pdfWhitespace(text.charCodeAt(i))) i++;
    if (text.startsWith('/' + type, i)) {
      const after = i + type.length + 1;
      if (type !== 'Page' || text[after] !== 's') count++;
    }
    cursor += 5;
  }
  return count;
}
function pdfDeclaredPageCounts(text: string) {
  const counts: number[] = []; let cursor = 0;
  while ((cursor = text.indexOf('/Type', cursor)) >= 0) {
    let i = cursor + 5; while (i < text.length && pdfWhitespace(text.charCodeAt(i))) i++;
    if (text.startsWith('/Pages', i)) {
      const countAt = text.indexOf('/Count', i + 6);
      if (countAt >= 0 && countAt - i <= 512) { const value = pdfInteger(text.slice(countAt), '/Count'); if (value !== null) counts.push(value); }
    }
    cursor += 5;
  }
  return counts;
}
function pdfStructuralText(source: string) {
  let out = ''; let cursor = 0; let streamAt: number;
  while ((streamAt = pdfStreamAt(source, cursor)) >= 0) {
    out += source.slice(cursor, streamAt);
    const end = source.indexOf('endstream', streamAt + 6); if (end < 0) throw new PaymentError('INVALID_REQUEST');
    cursor = end + 9;
  }
  return out + source.slice(cursor);
}
function pdfIntegerTokens(text: string) {
  const values: number[] = []; let i = 0;
  while (i < text.length) {
    while (i < text.length && pdfWhitespace(text.charCodeAt(i))) i++;
    if (i >= text.length) break;
    const start = i;
    while (i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
    if (i === start) throw new PaymentError('INVALID_REQUEST');
    const value = Number(text.slice(start, i));
    if (!Number.isSafeInteger(value)) throw new PaymentError('INVALID_REQUEST');
    values.push(value);
    if (i < text.length && !pdfWhitespace(text.charCodeAt(i))) throw new PaymentError('INVALID_REQUEST');
  }
  return values;
}
function countPdfPages(source: string) {
  const structural = pdfStructuralText(source);
  let pages = pdfTypeCount(structural, 'Page');
  const declared = pdfDeclaredPageCounts(structural);
  const objectStreams = source.includes('/ObjStm'); let parsedStreams = 0; let cursor = 0; let typeAt: number;
  while ((typeAt = source.indexOf('/Type', cursor)) >= 0) {
    let typeValue = typeAt + 5; while (typeValue < source.length && pdfWhitespace(source.charCodeAt(typeValue))) typeValue++;
    if (!source.startsWith('/ObjStm', typeValue)) { cursor = typeAt + 5; continue; }
    parsedStreams++; if (parsedStreams > 256) throw new PaymentError('INVALID_REQUEST');
    const dictionaryStart = source.lastIndexOf('<<', typeAt); const streamAt = pdfStreamAt(source, typeValue);
    if (dictionaryStart < 0 || streamAt < 0) throw new PaymentError('INVALID_REQUEST');
    const dictionary = source.slice(dictionaryStart, streamAt); const n = pdfInteger(dictionary, '/N'); const first = pdfInteger(dictionary, '/First');
    if (n === null || n < 1 || n > 10000 || first === null || first < 0) throw new PaymentError('INVALID_REQUEST');
    let streamStart = streamAt + 6; while (streamStart < source.length && (source.charCodeAt(streamStart) === 10 || source.charCodeAt(streamStart) === 13)) streamStart++;
    const length = pdfInteger(dictionary, '/Length'); let streamEnd = length === null ? source.indexOf('endstream', streamStart) : streamStart + length;
    if (streamEnd < streamStart || streamEnd > source.length) throw new PaymentError('INVALID_REQUEST');
    if (length === null) while (streamEnd > streamStart && (source.charCodeAt(streamEnd - 1) === 10 || source.charCodeAt(streamEnd - 1) === 13)) streamEnd--;
    const raw = Buffer.from(source.slice(streamStart, streamEnd), 'latin1'); let decoded: Buffer;
    if (dictionary.includes('/FlateDecode')) { try { decoded = inflateSync(raw, { maxOutputLength: 8 * 1024 * 1024 }); } catch { throw new PaymentError('INVALID_REQUEST'); } }
    else if (dictionary.includes('/Filter')) throw new PaymentError('INVALID_REQUEST'); else decoded = raw;
    if (first > decoded.length) throw new PaymentError('INVALID_REQUEST');
    const header = pdfIntegerTokens(decoded.subarray(0, first).toString('latin1'));
    if (header.length !== n * 2 || header.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new PaymentError('INVALID_REQUEST');
    const body = decoded.subarray(first).toString('latin1'); let previous = -1;
    for (let i = 0; i < n; i++) {
      const start = header[i * 2 + 1]; const end = i + 1 < n ? header[(i + 1) * 2 + 1] : body.length;
      if (start < previous || end < start || end > body.length) throw new PaymentError('INVALID_REQUEST'); previous = start;
      const object = body.slice(start, end); pages += pdfTypeCount(object, 'Page'); declared.push(...pdfDeclaredPageCounts(object));
    }
    cursor = streamEnd;
  }
  if (objectStreams && parsedStreams === 0) throw new PaymentError('INVALID_REQUEST');
  return { pages, declared };
}

/** PagBank Orders API. Only implemented/account-enabled methods are advertised. */
export class PagBankProvider extends GenericPaymentProvider {
  constructor() {
    super('PAGBANK', 'pagbank');
  }
  capabilities(ctx: ProviderContext) {
    if (!ctx.credentials.access_token || !ctx.webhookSecret || !ctx.credentials.notification_url?.startsWith('https://')) return [];
    const enabled = new Set((ctx.credentials.enabled_methods || '').split(',').map((v) => v.trim().toUpperCase()).filter(Boolean));
    const requiredCustomerFields = ['name', 'email', 'tax_id'] as const;
    const out = [];
    if (enabled.has('PIX')) out.push(capability('PIX', { refund: true, partialRefund: true, requiredCustomerFields: [...requiredCustomerFields] }));
    if (enabled.has('CREDIT_CARD')) out.push(capability('CREDIT_CARD', {
      cancel: false, refund: true, partialRefund: true, tokenization: true, maxInstallments: 12,
      requiredCustomerFields: [...requiredCustomerFields],
    }));
    if (enabled.has('DEBIT_CARD') && ctx.credentials.debit_3ds_enabled === 'true') out.push(capability('DEBIT_CARD', {
      cancel: false, refund: true, partialRefund: true, tokenization: true, threeDS: true,
      requiredCustomerFields: [...requiredCustomerFields],
    }));
    if (enabled.has('BOLETO')) out.push(capability('BOLETO', {
      refund: true, partialRefund: true, requiredCustomerFields: [...requiredCustomerFields],
    }));
    return out;
  }
  private call(ctx: ProviderContext, path: string, data?: object) {
    if (!ctx.credentials.access_token) throw new PaymentError('PROVIDER_UNAVAILABLE');
    const base = ctx.environment === 'teste' ? 'https://sandbox.api.pagseguro.com' : 'https://api.pagseguro.com';
    return providerRequest(`${base}${path}`, {
      method: data ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${ctx.credentials.access_token}`,
        'Content-Type': 'application/json',
        'x-idempotency-key': ctx.operationKey,
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  }
  async createPaymentIntent(ctx: ProviderContext, input: PaymentInput): Promise<PaymentResult> {
    if (!this.supports(ctx, input.method) || !/^([0-9]{11}|[0-9]{14})$/.test(input.taxId || '') ||
        !input.customerName || !/^\S+@\S+\.\S+$/.test(input.email) || !Number.isSafeInteger(input.amount) || input.amount < 1)
      throw new PaymentError('INVALID_REQUEST');
    const customer = { name: input.customerName, email: input.email, tax_id: input.taxId };
    const common = {
      reference_id: input.reference,
      customer,
      items: [{ reference_id: input.reference, name: 'Pedido BROBOND', quantity: 1, unit_amount: input.amount }],
      ...(ctx.credentials.notification_url ? { notification_urls: [ctx.credentials.notification_url] } : {}),
    };
    let payload: Record<string, unknown>;
    if (input.method === 'PIX') {
      payload = { ...common, qr_codes: [{ amount: { value: input.amount }, ...(input.expiresAt ? { expiration_date: input.expiresAt } : {}) }] };
    } else if (input.method === 'BOLETO') {
      const address = input.customerAddress;
      if (input.amount < 20 || !address || !/^\d{8}$/.test(address.postalCode) ||
          !address.street || !address.number || !address.locality || !address.city ||
          !/^[A-Z]{2}$/.test(address.regionCode) || !/^\d{4}-\d{2}-\d{2}$/.test(input.boletoDueDate || ''))
        throw new PaymentError('INVALID_REQUEST');
      const daysUntilExpiration = Math.ceil((Date.parse(input.boletoDueDate + 'T23:59:59Z') - Date.now()) / 86400000);
      if (!Number.isSafeInteger(daysUntilExpiration) || daysUntilExpiration < 1 || daysUntilExpiration > 90)
        throw new PaymentError('INVALID_REQUEST');
      payload = {
        ...common,
        charges: [{
          reference_id: input.reference,
          description: 'Pedido BROBOND',
          amount: { value: input.amount, currency: 'BRL' },
          payment_method: {
            type: 'BOLETO',
            boleto: {
              template: 'proposta',
              due_date: input.boletoDueDate,
              days_until_expiration: String(daysUntilExpiration),
              holder: { ...customer, address: {
                street: address.street, number: address.number, postal_code: address.postalCode,
                locality: address.locality, city: address.city, region: address.regionCode, region_code: address.regionCode,
                country: 'Brasil', ...(address.complement ? { complement: address.complement } : {}),
              } },
              instruction_lines: { line_1: 'Pagamento até a data de vencimento', line_2: 'Boleto emitido pela BROBOND' },
            },
          },
        }],
      };
    } else if (input.method === 'CREDIT_CARD' || input.method === 'DEBIT_CARD') {
      const hasToken = typeof input.token === 'string' && /^[A-Za-z0-9_-]{8,512}$/.test(input.token);
      const hasEncrypted = typeof input.encryptedCard === 'string' && input.encryptedCard.length >= 32 &&
        input.encryptedCard.length <= 8192 && /^[A-Za-z0-9+/=_-]+$/.test(input.encryptedCard);
      if (hasToken === hasEncrypted || (input.method === 'DEBIT_CARD' && !input.authenticationId) ||
          (input.authenticationId && !/^[A-Za-z0-9_-]{8,160}$/.test(input.authenticationId)) ||
          !Number.isInteger(input.installments) || input.installments < 1 || input.installments > 12)
        throw new PaymentError('INVALID_REQUEST');
      const paymentMethod = {
        type: input.method,
        installments: input.method === 'DEBIT_CARD' ? 1 : input.installments,
        capture: true,
        card: hasToken ? { id: input.token } : { encrypted: input.encryptedCard },
        ...(input.authenticationId ? { authentication_method: { type: 'THREEDS', id: input.authenticationId } } : {}),
      };
      payload = { ...common, charges: [{
        reference_id: input.reference,
        description: 'Pedido BROBOND',
        amount: { value: input.amount, currency: 'BRL' },
        payment_method: paymentMethod,
      }] };
    } else {
      throw new PaymentError('INVALID_PAYMENT_METHOD');
    }
    const r = await this.call(ctx, '/orders', payload);
    if (!r.id) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    if (input.method === 'PIX') return {
      reference: r.id, status: 'PENDING',
      providerReferenceAliases: [r.qr_codes?.[0]?.id].filter((value: unknown): value is string => typeof value === 'string'),
      action: { type: 'PIX', code: r.qr_codes?.[0]?.text, expiresAt: r.qr_codes?.[0]?.expiration_date },
    };
    const charge = Array.isArray(r.charges) ? r.charges[0] : null;
    if (!charge?.id) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const status = String(charge.status || '');
    const resultStatus = status === 'PAID' ? 'PAID' : status === 'DECLINED' ? 'FAILED' : 'PENDING';
    if (input.method === 'BOLETO') {
      const boleto = charge.payment_method?.boleto || {};
      const pdf = Array.isArray(charge.links) ? charge.links.find((link: any) =>
        link?.media === 'application/pdf' && typeof link.href === 'string' && link.href.startsWith('https://boleto.pagseguro.com.br/')) : null;
      return {
        reference: r.id, status: resultStatus, amount: input.amount, currency: 'BRL',
        providerReferenceAliases: aliasesFromCharge(charge),
        action: { type: 'BOLETO', code: boleto.formatted_barcode || boleto.barcode,
          ticketUrl: pdf?.href, nossoNumero: boleto.id, expiresAt: boleto.due_date },
      };
    }
    return { reference: r.id, providerReferenceAliases: aliasesFromCharge(charge), status: resultStatus, amount: input.amount, currency: 'BRL' };
  }
  async getPayment(ctx: ProviderContext, reference: string): Promise<PaymentResult> {
    const r = await this.call(ctx, `/orders/${encodeURIComponent(reference)}`);
    type Charge = { id?: string; status?: string; reference_id?: string; payment_response?: { reference?: string }; payment_method?: Record<string, any>; amount?: { currency?: string; summary?: { paid?: number; refunded?: number } } };
    type Item = { unit_amount?: number; quantity?: number };
    if (r.id !== reference || !Array.isArray(r.items) || !Array.isArray(r.charges))
      throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const items = r.items as Item[];
    if (!items.length || items.some((i) => !Number.isSafeInteger(i.unit_amount) || Number(i.unit_amount) < 0 ||
        !Number.isSafeInteger(i.quantity) || Number(i.quantity) <= 0)) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const amount = items.reduce((n, i) => n + Number(i.unit_amount) * Number(i.quantity), 0);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const allCharges = r.charges as Charge[];
    const charges = allCharges.filter((c) => ['PAID', 'CANCELED'].includes(String(c.status)));
    if (new Set(allCharges.map((c) => c.id)).size !== allCharges.length) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    if (charges.some((c) => !c.id || c.amount?.currency !== 'BRL' || !Number.isSafeInteger(c.amount?.summary?.paid) ||
        Number(c.amount?.summary?.paid) < 0 || !Number.isSafeInteger(c.amount?.summary?.refunded) ||
        Number(c.amount?.summary?.refunded) < 0 || Number(c.amount?.summary?.refunded) > Number(c.amount?.summary?.paid)))
      throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const paid = charges.reduce((n, c) => n + Number(c.amount!.summary!.paid), 0);
    const refunded = charges.reduce((n, c) => n + Number(c.amount!.summary!.refunded), 0);
    if (!Number.isSafeInteger(paid) || !Number.isSafeInteger(refunded) || (paid !== 0 && paid !== amount) ||
        (charges.some((c) => c.status === 'PAID') && paid !== amount)) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    return {
      reference: String(r.id), amount, currency: 'BRL', refunded: charges.length ? refunded : undefined,
      providerReferenceAliases: [...new Set(allCharges.flatMap((charge) => aliasesFromCharge(charge)))],
      status: refunded === amount && paid > 0 ? 'REFUNDED' : refunded > 0 ? 'PARTIALLY_REFUNDED' :
        charges.some((c) => c.status === 'PAID') ? 'PAID' :
        allCharges.length > 0 && allCharges.every((c) => c.status === 'DECLINED') ? 'FAILED' :
        charges.length > 0 && charges.every((c) => c.status === 'CANCELED') ? 'CANCELED' : 'PENDING',
    };
  }
  async refund(ctx: ProviderContext, reference: string, amount: number): Promise<PaymentResult> {
    const order = await this.call(ctx, `/orders/${encodeURIComponent(reference)}`);
    if (order.id !== reference || !Array.isArray(order.charges)) throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const paid = order.charges.filter((c: { status?: string }) => c.status === 'PAID');
    if (paid.length !== 1 || !paid[0]?.id) throw new PaymentError('INVALID_REQUEST');
    const charge = paid[0];
    await this.call(ctx, `/charges/${encodeURIComponent(charge.id)}/cancel`, { amount: { value: amount } });
    return this.getPayment(ctx, reference);
  }
  async create3dsBootstrap(ctx: ProviderContext): Promise<{ session: string; publicKey: string; environment: 'SANDBOX' | 'PROD'; expiresIn?: number }> {
    if (!ctx.credentials.access_token) throw new PaymentError('PROVIDER_UNAVAILABLE');
    const sessionBase = ctx.environment === 'teste' ? 'https://sandbox.sdk.pagseguro.com' : 'https://sdk.pagseguro.com';
    let sessionResponse: Response;
    try {
      sessionResponse = await fetch(`${sessionBase}/checkout-sdk/sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.credentials.access_token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new PaymentError('TIMEOUT', true);
    }
    if (!sessionResponse.ok) throw new PaymentError(sessionResponse.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'INVALID_REQUEST', sessionResponse.status >= 500);
    const sessionBody = await sessionResponse.json().catch(() => null) as Record<string, unknown> | null;
    const session = sessionBody && [sessionBody.session, sessionBody.id, sessionBody.session_id].find((v) => typeof v === 'string');
    if (typeof session !== 'string' || session.length < 8 || session.length > 512)
      throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const key = await this.call({ ...ctx, operationKey: `pagbank-public-key:${randomUUID()}` }, '/public-keys', { type: 'card' });
    if (typeof key.public_key !== 'string' || key.public_key.length < 64 || key.public_key.length > 4096)
      throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    const expiresIn = Number(sessionBody?.expires_in);
    return { session, publicKey: key.public_key, environment: ctx.environment === 'teste' ? 'SANDBOX' : 'PROD', ...(Number.isSafeInteger(expiresIn) && expiresIn > 0 ? { expiresIn } : {}) };
  }
  async getChargeback(ctx: ProviderContext, id: string): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new PaymentError('INVALID_REQUEST');
    const result = await this.call(ctx, `/chargebacks/${encodeURIComponent(id)}`);
    if (String(result.id || '') !== id || typeof result.status !== 'string')
      throw new PaymentError('UNKNOWN_PROVIDER_ERROR', true);
    return result as Record<string, unknown>;
  }
  async submitChargebackEvidence(ctx: ProviderContext, id: string, pdf: Uint8Array): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(id) || pdf.byteLength < 8 || pdf.byteLength > 4 * 1024 * 1024)
      throw new PaymentError('INVALID_REQUEST');
    const bytes = Buffer.from(pdf);
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new PaymentError('INVALID_REQUEST');
    const source = bytes.toString('latin1');
    // Count direct and compressed structural page dictionaries; ignore content-stream text.
    const pageTree = countPdfPages(source);
    if (pageTree.pages > 18 || pageTree.declared.some((count) => count > 18) || !source.includes('%%EOF'))
      throw new PaymentError('INVALID_REQUEST');
    if (!ctx.credentials.access_token) throw new PaymentError('PROVIDER_UNAVAILABLE');
    const base = ctx.environment === 'teste' ? 'https://sandbox.api.pagseguro.com' : 'https://api.pagseguro.com';
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), 'evidence.pdf');
    let response: Response;
    try {
      response = await fetch(`${base}/chargebacks/${encodeURIComponent(id)}/disputes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.credentials.access_token}`, 'x-idempotency-key': ctx.operationKey },
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new PaymentError('TIMEOUT', true);
    }
    if (!response.ok) {
      if (response.status === 429) throw new PaymentError('RATE_LIMITED');
      if (response.status >= 500) throw new PaymentError('PROVIDER_UNAVAILABLE', true);
      throw new PaymentError('INVALID_REQUEST');
    }
    const result = await response.json().catch(() => ({}));
    return result && typeof result === 'object' ? result as Record<string, unknown> : {};
  }
  verifyWebhook(ctx: ProviderContext, raw: string, headers: Record<string, string | undefined>) {
    // PagBank authenticates with SHA256(token + '-' + original payload), not HMAC.
    const token = ctx.credentials.access_token;
    const supplied = headers['x-authenticity-token'] || '';
    // R-10: sem segredo de webhook próprio configurado, nada é aceito (falha fechada).
    // Segredo vazio ou só espaços é ausente (defesa própria do verificador, sem depender da configuração).
    if (!ctx.webhookSecret || !String(ctx.webhookSecret).trim()) return false;
    if (!token || !/^[a-f\d]{64}$/i.test(supplied)) return false;
    return timingSafeEqual(Buffer.from(createHash('sha256').update(`${token}-${raw}`).digest('hex')), Buffer.from(supplied.toLowerCase()));
  }
  parseWebhook(raw: string) {
    try {
      const b = JSON.parse(raw);
      const orderId = String(b.id || '');
      if (!orderId.startsWith('ORDE_')) return null;
      // P3-02: o payload do webhook de Order NÃO tem um identificador de
      // notificação no topo, mas o contrato oficial inclui, para PIX, um
      // `charges[].payment_method.pix.notification_id` (formato `NTF_...`) que
      // identifica a NOTIFICAÇÃO. Fonte:
      // developer.pagbank.com.br/reference/webhooks ("notification_id").
      // A identidade é:
      //   1. os `notification_id` oficiais, quando presentes (mais estável que
      //      qualquer composição — uma reentrega do mesmo aviso mantém o mesmo
      //      id mesmo com bytes diferentes);
      //   2. senão, a Order (`id`) + o conjunto normalizado de cobranças
      //      (`charges[].id` + `charges[].status`) — de modo que:
      //        • reentrega do mesmo estado, com formatação diferente, deduplica;
      //        • mudança legítima de estado da MESMA cobrança é um evento novo;
      //        • uma nova cobrança na mesma Order também é um evento novo.
      // O hash do corpo continua como evidência complementar em
      // `gateway_webhook_events.payload_hash` (nunca como chave de deduplicação).
      const charges = Array.isArray(b.charges) ? (b.charges as Record<string, unknown>[]) : [];
      const notificationIds = [
        ...new Set(
          charges
            .map((c) => {
              const pm = c?.payment_method as Record<string, unknown> | undefined;
              const pix = pm?.pix as Record<string, unknown> | undefined;
              const ntf = String(pix?.notification_id ?? '');
              return ntf.startsWith('NTF_') ? ntf : '';
            })
            .filter(Boolean)
        ),
      ].sort();
      if (notificationIds.length) return { id: `${orderId}:${notificationIds.join('|')}`.slice(0, 300), reference: orderId, type: 'order.notification' };
      const assinatura = charges.length
        ? charges
            .map((c) => `${String(c?.id ?? '')}:${String(c?.status ?? '')}`)
            .sort()
            .join('|')
        : String(b.status ?? '');
      return { id: `${orderId}:${assinatura}`.slice(0, 300), reference: orderId, type: 'order.updated' };
    } catch {
      return null;
    }
  }
  async healthCheck(ctx: ProviderContext): Promise<'DEGRADED' | 'NOT_CONFIGURED'> {
    // No fabricated connectivity: there is no undocumented ping endpoint.
    return ctx.credentials.access_token && ctx.webhookSecret ? 'DEGRADED' : 'NOT_CONFIGURED';
  }
}
