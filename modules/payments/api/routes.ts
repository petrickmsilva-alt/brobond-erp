import express, { type Request, type Response, type NextFunction } from 'express';
import { createHash } from 'node:crypto';
import { currentUser, exigirReautenticacao } from '../../../server/src/auth';
import { escopoDoAtor } from '../../../server/src/empresa';
import { checkAccess, getStore } from '../../../server/src/services';
import { getResource } from '../../../server/src/resources';
import { HttpError } from '../../../server/src/errors';
import { R_GATEWAY_CONFIGS, R_GATEWAY_WEBHOOK_EVENTS } from '../../../server/src/gateway';
import { cifrarSegredo, chaveFraca } from '../../../server/src/segredos';
import { METHODS, PROVIDERS, RECONCILIATION_STATES, type ProviderCode } from '../domain/payment';
import { readiness, account, availableMethods } from '../application/configuration';
import { paymentEngine } from '../orchestration/payment-orchestrator';
import {
  R_METHODS,
  R_ROUTING,
  R_INTENTS,
  R_ATTEMPTS,
  R_OPERATIONS,
  R_REFUNDS,
  R_DISPUTES,
  R_DISPUTE_EVENTS,
  R_SETTLEMENTS,
  R_LATE_REVIEWS,
} from '../infrastructure/resources';
import { locked } from '../infrastructure/locking';
import { listPayouts, payoutDetail, importPayout, matchPayout, correctPayout, unlinkPayout } from '../application/payouts';
import {
  configConciliacaoAutomatica,
  definirConciliacaoAutomatica,
  executarConciliacaoAutomatica,
} from '../application/conciliacaoRepasses';
import { listDisputes, disputeDetail, registerDispute, addDisputeEvidence, transitionDispute } from '../application/disputes';
import { fetchPagBankEdiDay, buildPagBankPayoutCandidates } from '../application/pagbank-edi';
import { PagBankProvider } from '../providers/pagbank';
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res)).catch(next);
};
export const paymentsRouter = express.Router();
paymentsRouter.get('/payouts', wrap(listPayouts));
paymentsRouter.get('/payouts/:id', wrap(payoutDetail));
paymentsRouter.post('/payouts/import', wrap(importPayout));
/**
 * Pull validated PagBank EDI data and import only cashouts whose settlement
 * lines reconcile arithmetically. Unmapped/unsupported events remain untouched.
 * EDI has no sandbox; this endpoint is admin-only and read-only at PagBank.
 */
paymentsRouter.post('/providers/PAGBANK/3ds/bootstrap', wrap(async (req, res) => {
  const { empresaId } = authorize(req);
  const configured = await account(empresaId, 'PAGBANK');
  if (configured.provider.code !== 'PAGBANK' || configured.config?.ativo !== true) throw new HttpError(409, 'Ative a integração PagBank antes de iniciar uma sessão 3DS.');
  const bootstrap = await (configured.provider as PagBankProvider).create3dsBootstrap(configured.context);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ session: bootstrap.session, public_key: bootstrap.publicKey, env: bootstrap.environment, expires_in: bootstrap.expiresIn });
}));
paymentsRouter.post('/providers/PAGBANK/edi/import', wrap(async (req, res) => {
  const { empresaId, actor } = authorize(req, true);
  if (actor.perfil !== 'admin') throw new HttpError(403, 'Somente administradores podem importar extratos EDI.');
  const date = String(req.body?.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > new Date().toISOString().slice(0, 10))
    throw new HttpError(400, 'Informe uma data EDI válida, não futura.');
  const configured = await account(empresaId, 'PAGBANK');
  if (configured.provider.code !== 'PAGBANK' || configured.config?.ativo !== true) throw new HttpError(409, 'Ative a integração PagBank antes de importar extratos EDI.');
  const [financial, cashouts] = await Promise.all([
    fetchPagBankEdiDay(configured.context, date, 'financial'),
    fetchPagBankEdiDay(configured.context, date, 'cashouts'),
  ]);
  const candidates = buildPagBankPayoutCandidates(financial.details, cashouts.details, date);
  const cashoutGroups = new Set(cashouts.details.map((row) => String(row.codigo_cashout || '').trim()).filter(Boolean));
  const imported: { payout_id?: number; idempotente?: boolean; error?: string }[] = [];
  for (const report of candidates) {
    let responseBody: any = null;
    const fakeResponse = {
      status(_status: number) { return this; },
      json(body: unknown) { responseBody = body; return this; },
    } as unknown as Response;
    const previousBody = req.body;
    try {
      req.body = report;
      await importPayout(req, fakeResponse);
      imported.push({ payout_id: Number(responseBody?.payout?.id), idempotente: Boolean(responseBody?.idempotente) });
    } catch (error) {
      imported.push({ error: error instanceof HttpError ? error.message : 'IMPORT_FAILED' });
    } finally {
      req.body = previousBody;
    }
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({
    date, validated: financial.validated && cashouts.validated,
    financial_records: financial.totalElements, cashout_records: cashouts.totalElements,
    cashout_groups: cashoutGroups.size,
    candidate_reports: candidates.length, imported,
    failed_imports: imported.filter((item) => item.error).length,
    ignored_unmapped_or_unsupported: Math.max(0, cashoutGroups.size - candidates.length),
  });
}));
paymentsRouter.post('/payouts/:id/match', wrap(matchPayout));
paymentsRouter.post('/payouts/:id/correct', wrap(correctPayout));
paymentsRouter.post('/payouts/:id/unlink', wrap(unlinkPayout));
// Conciliação automática de repasses (varredura repasse↔extrato).
paymentsRouter.get(
  '/payouts-auto-reconcile',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    res.json(await configConciliacaoAutomatica(empresaId));
  })
);
paymentsRouter.put(
  '/payouts-auto-reconcile',
  wrap(async (req, res) => {
    const { empresaId, actor } = authorize(req, true);
    if (actor.perfil !== 'admin') throw new HttpError(403, 'Apenas administradores ligam a conciliação automática de repasses.');
    if (typeof req.body?.enabled !== 'boolean') throw invalid();
    const config = await definirConciliacaoAutomatica(empresaId, req.body.enabled, actor.name);
    await audit(req, `conciliação automática de repasses ${config.habilitado ? 'ligada' : 'desligada'}`);
    res.json(config);
  })
);
paymentsRouter.post(
  '/payouts-auto-reconcile/run',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    if (!(await configConciliacaoAutomatica(empresaId)).habilitado)
      throw new HttpError(409, 'A conciliação automática de repasses está desligada para esta empresa.');
    res.json(await executarConciliacaoAutomatica(empresaId));
  })
);
paymentsRouter.get('/disputes', wrap(listDisputes));
paymentsRouter.get('/disputes/:id', wrap(disputeDetail));
paymentsRouter.post('/disputes', wrap(registerDispute));
paymentsRouter.post('/disputes/:id/evidence', wrap(addDisputeEvidence));
paymentsRouter.post('/disputes/:id/pagbank-submit', express.raw({ type: 'application/pdf', limit: '4mb' }), wrap(async (req, res) => {
  const { empresaId, actor } = authorize(req, true);
  if (actor.perfil !== 'admin') throw new HttpError(403, 'Somente administradores podem enviar defesa ao PagBank.');
  exigirReautenticacao(req);
  const disputeId = Number(req.params.id);
  if (!Number.isSafeInteger(disputeId) || disputeId <= 0) throw invalid();
  const operationKey = String(req.get('Idempotency-Key') || '');
  if (!/^[A-Za-z0-9._:-]{8,160}$/.test(operationKey)) throw new HttpError(400, 'Informe Idempotency-Key válida.');
  let pdf: Buffer;
  if (Buffer.isBuffer(req.body)) pdf = req.body;
  else {
    const encoded = req.body?.pdf_base64;
    if (typeof encoded !== 'string' || encoded.length > 5_600_000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
      throw new HttpError(400, 'Envie um PDF válido de até 4 MB.');
    pdf = Buffer.from(encoded, 'base64');
    if (pdf.toString('base64') !== encoded) throw new HttpError(400, 'PDF base64 inválido.');
  }
  if (pdf.length < 8 || pdf.length > 4 * 1024 * 1024 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-')
    throw new HttpError(400, 'Envie um arquivo PDF válido de até 4 MB.');
  const requestHash = createHash('sha256').update(pdf).digest('hex');
  const eventKey = `pagbank-submit:${disputeId}:${createHash('sha256').update(operationKey).digest('hex')}`;
  const configured = await account(empresaId, 'PAGBANK');
  if (configured.provider.code !== 'PAGBANK' || configured.config?.ativo !== true) throw new HttpError(409, 'Ative a integração PagBank antes de enviar defesa.');
  const provider = configured.provider as PagBankProvider;
  const s = getStore();
  const pending = await locked(empresaId, `dispute-submit:${disputeId}`, async (tx) => {
    const row = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId }, tx);
    if (!row) throw new HttpError(404, 'Disputa não encontrada.');
    if (row.provider !== 'PAGBANK' || !row.external_dispute_id) throw new HttpError(409, 'Disputa não vinculada a um chargeback PagBank.');
    if (!['DISPUTE_OPENED', 'UNDER_REVIEW', 'EVIDENCE_REQUIRED'].includes(String(row.status)))
      throw new HttpError(409, 'Disputa não está em estado elegível para envio de evidência.');
    const previous = await s.findOneWhere(R_DISPUTE_EVENTS, { empresa_id: empresaId, dispute_id: disputeId, idempotency_key: eventKey }, tx);
    if (previous) {
      if (previous.request_hash !== requestHash) throw new HttpError(409, 'Idempotency-Key já usada com outro PDF.');
      throw new HttpError(409, 'Envio anterior registrado; consulte o status do chargeback antes de qualquer nova tentativa.');
    }
    const unresolved = await Promise.all([
      s.findOneWhere(R_DISPUTE_EVENTS, { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_PENDING' }, tx),
      s.findOneWhere(R_DISPUTE_EVENTS, { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_UNCERTAIN' }, tx),
    ]);
    if (unresolved.some(Boolean))
      throw new HttpError(409, 'Há um envio externo pendente ou incerto; consulte o PagBank antes de reenviar.');
    const changed = await s.tryUpdateIf(R_DISPUTES, disputeId,
      { empresa_id: empresaId, status: row.status, version: row.version ?? null },
      { version: Number(row.version || 0) + 1, updated_at: new Date().toISOString() }, tx);
    if (!changed) throw new HttpError(409, 'Disputa mudou durante a preparação; atualize e tente novamente.');
    const event = await s.insert(R_DISPUTE_EVENTS, {
      empresa_id: empresaId, dispute_id: disputeId, kind: 'TRANSITION',
      from_status: row.status, to_status: 'SUBMISSION_PENDING', note: 'Envio PagBank iniciado; conteúdo não é armazenado.',
      external_reference: String(row.external_dispute_id), idempotency_key: eventKey, request_hash: requestHash,
      created_by: actor.id, created_at: new Date().toISOString(),
    }, tx);
    return { row: changed, event };
  }, 'read committed');
  const ctx = { ...configured.context, operationKey: `chargeback:${disputeId}:${operationKey}` };
  let uploadStarted = false;
  try {
    const chargeback = await provider.getChargeback(ctx, String(pending.row.external_dispute_id));
    if (chargeback.status !== 'AWAITING_EVIDENCE') {
      const mapped = chargeback.status === 'SUBMITTED_ISSUER' ? 'EVIDENCE_SUBMITTED' :
        chargeback.status === 'WON' || chargeback.status === 'LOST' || chargeback.status === 'CLOSED' ? String(chargeback.status) :
        chargeback.status === 'EXPIRED' ? 'CLOSED' : 'EVIDENCE_REQUIRED';
      await locked(empresaId, 'dispute-submit:' + disputeId, async (tx) => {
        await s.update(R_DISPUTE_EVENTS, Number(pending.event.id), { kind: 'NOTE', to_status: pending.row.status,
          note: 'PagBank informou ' + String(chargeback.status) + ' (' + mapped + ') antes do upload; nenhum PDF foi enviado. Consulte e confirme explicitamente qualquer desfecho financeiro.' }, tx);
      });
      throw new HttpError(409, 'PagBank informou o estado ' + String(chargeback.status) + '; o PDF não foi enviado. Consulte o status e confirme explicitamente o desfecho quando aplicável.');
    }
    uploadStarted = true;
    const result = await provider.submitChargebackEvidence(ctx, String(pending.row.external_dispute_id), pdf);
    await locked(empresaId, `dispute-submit:${disputeId}`, async (tx) => {
      const changed = await s.tryUpdateIf(R_DISPUTES, disputeId,
        { empresa_id: empresaId, status: pending.row.status, version: pending.row.version ?? null },
        { status: 'EVIDENCE_SUBMITTED', version: Number(pending.row.version || 0) + 1, updated_at: new Date().toISOString() }, tx);
      if (!changed) throw new HttpError(409, 'Resposta do PagBank recebida, mas a disputa mudou; reconciliação manual necessária.');
      await s.update(R_DISPUTE_EVENTS, Number(pending.event.id), {
        kind: 'TRANSITION', to_status: 'EVIDENCE_SUBMITTED', note: 'PagBank confirmou o recebimento da defesa PDF.',
        external_reference: String(result.id || pending.row.external_dispute_id),
      }, tx);
      await audit(req, 'defesa PDF enviada ao PagBank', disputeId, tx);
    }, 'read committed');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, status: 'EVIDENCE_SUBMITTED', provider: 'PAGBANK' });
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 409 && String(error.message).startsWith('PagBank informou'))) {
      const { PaymentError } = await import('../domain/payment');
      const uncertain = uploadStarted && (!(error instanceof PaymentError) || error.ambiguous);
      const rejected = uploadStarted && error instanceof PaymentError && !error.ambiguous;
      await locked(empresaId, 'dispute-submit:' + disputeId, async (tx) => {
        await s.update(R_DISPUTE_EVENTS, Number(pending.event.id), {
          kind: uncertain ? 'TRANSITION' : 'NOTE',
          to_status: uncertain ? 'SUBMISSION_UNCERTAIN' : pending.row.status,
          note: uncertain ? 'Resultado externo incerto após início do upload; consultar PagBank antes de reenviar.'
            : rejected ? 'PagBank respondeu com rejeição definitiva ao upload; nenhum recebimento foi confirmado e a tentativa pode ser corrigida antes de novo envio.'
            : 'Pré-validação falhou antes do upload; nenhum envio externo foi iniciado.',
        }, tx);
      }, 'read committed');
    }
    throw error;
  }
}));
paymentsRouter.get('/disputes/:id/pagbank-status', wrap(async (req, res) => {
  const { empresaId, actor } = authorize(req, true);
  if (actor.perfil !== 'admin') throw new HttpError(403, 'Somente administradores consultam o status externo do chargeback.');
  const disputeId = Number(req.params.id);
  if (!Number.isSafeInteger(disputeId) || disputeId <= 0) throw invalid();
  const s = getStore();
  const row = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId });
  if (!row) throw new HttpError(404, 'Disputa não encontrada.');
  if (row.provider !== 'PAGBANK' || !row.external_dispute_id) throw new HttpError(409, 'Disputa não vinculada a um chargeback PagBank.');
  const configured = await account(empresaId, 'PAGBANK');
  if (configured.provider.code !== 'PAGBANK' || configured.config?.ativo !== true) throw new HttpError(409, 'Ative a integração PagBank antes de consultar o status externo.');
  const provider = configured.provider as PagBankProvider;
  const chargeback = await provider.getChargeback({ ...configured.context, operationKey: `chargeback-status:${disputeId}` }, String(row.external_dispute_id));
  const mapped = chargeback.status === 'AWAITING_EVIDENCE' ? 'EVIDENCE_REQUIRED' :
    chargeback.status === 'SUBMITTED_ISSUER' ? 'EVIDENCE_SUBMITTED' :
    chargeback.status === 'WON' ? 'WON' :
    chargeback.status === 'LOST' ? 'LOST' :
    ['CLOSED', 'EXPIRED'].includes(String(chargeback.status)) ? 'CLOSED' : null;
  const [pendingEvent, uncertainEvent] = await Promise.all([
    s.findOneWhere(R_DISPUTE_EVENTS, { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_PENDING' }),
    s.findOneWhere(R_DISPUTE_EVENTS, { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_UNCERTAIN' }),
  ]);
  const hasUnresolvedSubmission = !!(pendingEvent || uncertainEvent);
  const pendingAgeMs = pendingEvent?.created_at ? Date.now() - new Date(String(pendingEvent.created_at)).getTime() : Number.POSITIVE_INFINITY;
  if (pendingEvent && pendingAgeMs >= 0 && pendingAgeMs < 5 * 60_000 && chargeback.status === 'AWAITING_EVIDENCE') {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ provider: 'PAGBANK', external_status: chargeback.status, local_status: row.status, submission_in_progress: true });
    return;
  }
  if (mapped && ['WON', 'LOST'].includes(mapped) && mapped !== row.status) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ provider: 'PAGBANK', external_status: chargeback.status, local_status: row.status,
      proposed_local_status: mapped, requires_financial_confirmation: true,
      financial_effect: mapped === 'LOST' ? 'CHARGEBACK_EXPENSE' : 'NONE' });
    return;
  }
  let localStatus = row.status;
  if (mapped && (mapped !== row.status || hasUnresolvedSubmission)) {
    const persisted = await locked(empresaId, 'dispute-submit:' + disputeId, async (tx) => {
      const changed = await s.tryUpdateIf(R_DISPUTES, disputeId,
        { empresa_id: empresaId, status: row.status, version: row.version ?? null },
        { status: mapped, version: Number(row.version || 0) + 1, updated_at: new Date().toISOString() }, tx);
      if (!changed) return false;
      for (const previousEvent of [pendingEvent, uncertainEvent].filter(Boolean)) {
        await s.update(R_DISPUTE_EVENTS, Number(previousEvent!.id), {
          to_status: mapped, note: 'Resultado de envio reconciliado pela consulta direta ao PagBank.',
        }, tx);
      }
      await s.insert(R_DISPUTE_EVENTS, {
        empresa_id: empresaId, dispute_id: disputeId, kind: 'TRANSITION',
        from_status: row.status, to_status: mapped, external_reference: String(row.external_dispute_id),
        note: 'Status consultado diretamente no PagBank.',
        idempotency_key: ('pagbank-status:' + disputeId + ':' + Number(row.version || 0) + ':' + mapped).slice(0, 160),
        request_hash: createHash('sha256').update(disputeId + ':' + (row.version || 0) + ':' + mapped).digest('hex'),
        created_by: actor.id, created_at: new Date().toISOString(),
      }, tx);
      await s.audit({ empresa_id: empresaId, usuario_id: actor.id, usuario: actor.name, acao: 'ajuste',
        recurso: 'payment_disputes', registro_id: disputeId, descricao: 'Status de chargeback sincronizado com PagBank',
        dados: { from_status: row.status, to_status: mapped } }, tx);
      return true;
    }, 'read committed');
    if (persisted) localStatus = mapped;
    else {
      const current = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId });
      localStatus = current?.status || row.status;
    }
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ provider: 'PAGBANK', external_status: chargeback.status, local_status: localStatus });
}));
paymentsRouter.post('/disputes/:id/pagbank-status/confirm', wrap(async (req, res) => {
  const { empresaId, actor } = authorize(req, true);
  if (actor.perfil !== 'admin') throw new HttpError(403, 'Somente administradores confirmam o desfecho financeiro do chargeback.');
  const disputeId = Number(req.params.id);
  if (!Number.isSafeInteger(disputeId) || disputeId <= 0) throw invalid();
  const s = getStore();
  const row = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId });
  if (!row) throw new HttpError(404, 'Disputa não encontrada.');
  if (row.provider !== 'PAGBANK' || !row.external_dispute_id) throw new HttpError(409, 'Disputa não vinculada a um chargeback PagBank.');
  const configured = await account(empresaId, 'PAGBANK');
  if (configured.provider.code !== 'PAGBANK' || configured.config?.ativo !== true) throw new HttpError(409, 'Ative a integração PagBank antes de confirmar o desfecho.');
  const chargeback = await (configured.provider as PagBankProvider).getChargeback(
    { ...configured.context, operationKey: 'chargeback-confirm:' + disputeId + ':' + Number(row.version || 0) }, String(row.external_dispute_id));
  const mapped = chargeback.status === 'WON' || chargeback.status === 'LOST' ? String(chargeback.status) : null;
  if (!mapped) throw new HttpError(409, 'PagBank ainda não informou um desfecho financeiro WON ou LOST.');
  if (['WON', 'LOST', 'CLOSED'].includes(String(row.status)) && row.status !== mapped)
    throw new HttpError(409, 'O desfecho local já é terminal e diverge do PagBank; reconciliação manual obrigatória.');
  if (row.status === mapped) {
    await locked(empresaId, 'dispute:' + disputeId, async (tx) => {
      const current = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId }, tx);
      if (!current || current.status !== mapped) throw new HttpError(409, 'Disputa mudou durante a confirmação; atualize e tente novamente.');
      const [pendingEvents, uncertainEvents] = await Promise.all([
        s.list(R_DISPUTE_EVENTS, { page: 1, pageSize: 100, filter: { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_PENDING' } }, tx),
        s.list(R_DISPUTE_EVENTS, { page: 1, pageSize: 100, filter: { empresa_id: empresaId, dispute_id: disputeId, to_status: 'SUBMISSION_UNCERTAIN' } }, tx),
      ]);
      for (const event of [...pendingEvents.rows, ...uncertainEvents.rows]) await s.update(R_DISPUTE_EVENTS, Number(event.id), {
        to_status: mapped, note: 'Desfecho financeiro já confirmado; tentativa de envio encerrada pela reconciliação PagBank.'
      }, tx);
    }, 'read committed');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ provider: 'PAGBANK', local_status: mapped, already_confirmed: true });
    return;
  }
  const previousBody = req.body;
  const previousKey = req.headers['idempotency-key'];
  req.body = { status: mapped, note: 'Desfecho financeiro confirmado explicitamente após consulta ao PagBank.',
    external_reference: String(chargeback.id || row.external_dispute_id), confirm_external: true, expected_version: Number(row.version || 0) };
  req.headers['idempotency-key'] = 'pagbank-status:' + disputeId + ':' + Number(row.version || 0) + ':' + mapped;
  let transitionResult: unknown = null;
  const internalResponse = { setHeader() { return this; }, json(value: unknown) { transitionResult = value; return this; } } as unknown as Response;
  try { await transitionDispute(req, internalResponse); }
  finally {
    req.body = previousBody;
    if (previousKey === undefined) delete req.headers['idempotency-key'];
    else req.headers['idempotency-key'] = previousKey;
  }
  const current = await s.findOneWhere(R_DISPUTES, { empresa_id: empresaId, id: disputeId });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ provider: 'PAGBANK', local_status: current?.status || row.status, financial_transition: true, result: transitionResult });
}));
paymentsRouter.post('/disputes/:id/transition', wrap(transitionDispute));
function authorize(req: Request, manage = false) {
  const actor = currentUser(req);
  if (!actor) throw new HttpError(401, 'Autenticação necessária.');
  checkAccess(getResource('commerce_pedidos')!, actor, 'read');
  if (manage && !['admin', 'gerente'].includes(actor.perfil)) throw new HttpError(403, 'Apenas gerentes e administradores.');
  return { actor, empresaId: escopoDoAtor(actor).empresaId };
}
async function audit(req: Request, event: string, id: number | null = null, tx?: import('../../../server/src/store').Tx) {
  const { actor, empresaId } = authorize(req, true);
  await getStore().audit(
    {
      empresa_id: empresaId,
      usuario_id: actor.id,
      usuario: actor.name,
      acao: 'ajuste',
      recurso: 'payment_engine',
      registro_id: id,
      descricao: event,
    },
    tx
  );
}
const invalid = () => new HttpError(400, 'Configuração de pagamento inválida.');
paymentsRouter.get(
  '/',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req);
    res.json(await readiness(empresaId));
  })
);
paymentsRouter.get(
  '/providers',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    res.json({ providers: (await readiness(empresaId)).providers });
  })
);
paymentsRouter.put(
  '/providers/:code',
  wrap(async (req, res) => {
    const { empresaId, actor } = authorize(req, true);
    if (actor.perfil !== 'admin') throw new HttpError(403, 'Apenas administradores configuram providers.');
    exigirReautenticacao(req);
    const code = String(req.params.code) as ProviderCode;
    if (!PROVIDERS.includes(code)) throw invalid();
    const b = req.body || {};
    if (!['teste', 'producao'].includes(b.environment) || typeof b.enabled !== 'boolean') throw invalid();
    if (process.env.NODE_ENV === 'production' && chaveFraca()) throw new HttpError(503, 'Chave dedicada de criptografia necessária.');
    const allowed = ['access_token', 'secret_key', 'enabled_methods', 'return_url', 'notification_url', 'capture_mode', 'debit_3ds_enabled', 'edi_user', 'edi_token'];
    const credentials = b.credentials;
    if (
      credentials &&
      (typeof credentials !== 'object' ||
        Array.isArray(credentials) ||
        Object.keys(credentials).some((k) => !allowed.includes(k) || typeof credentials[k] !== 'string'))
    )
      throw invalid();
    if (credentials?.capture_mode && !['manual', 'automatic'].includes(credentials.capture_mode)) throw invalid();
    if (credentials?.debit_3ds_enabled && !['true', 'false'].includes(credentials.debit_3ds_enabled)) throw invalid();
    if (credentials?.enabled_methods && credentials.enabled_methods.split(',').some((m: string) => !['PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'BOLETO'].includes(m.trim().toUpperCase())))
      throw invalid();
    if ((credentials?.edi_user && !/^\d{5,20}$/.test(credentials.edi_user)) || (credentials?.edi_token && credentials.edi_token.length > 512))
      throw invalid();
    if (credentials?.return_url && !/^https:\/\//.test(credentials.return_url)) throw invalid();
    if (credentials?.notification_url && !/^https:\/\//.test(credentials.notification_url)) throw invalid();
    await locked(empresaId, `provider:${code}`, async (tx) => {
      const a = await account(empresaId, code);
      const old = a.config;
      const data = {
        empresa_id: empresaId,
        provider: a.provider.legacyId,
        ativo: b.enabled,
        ambiente: b.environment,
        ...(credentials
          ? { credenciais_cifradas: cifrarSegredo(JSON.stringify({ ...a.context.credentials, ...credentials })) }
          : old && !old.id
            ? { credenciais_cifradas: old.credenciais_cifradas }
            : {}),
        ...(typeof b.webhook_secret === 'string' && b.webhook_secret
          ? { webhook_segredo_cifrado: cifrarSegredo(b.webhook_secret) }
          : old && !old.id
            ? { webhook_segredo_cifrado: old.webhook_segredo_cifrado }
            : {}),
        health_status: null,
        health_checked_at: null,
        last_error: null,
        atualizado_em: new Date().toISOString(),
      };
      if (old?.id) await getStore().update(R_GATEWAY_CONFIGS, Number(old.id), data, tx);
      else await getStore().insert(R_GATEWAY_CONFIGS, data, tx);
      await audit(req, `provider ${code} ${b.enabled ? 'enabled/updated' : 'disabled'}`, old?.id || null, tx);
    });
    res.json({ ok: true });
  })
);
paymentsRouter.post(
  '/providers/:code/health',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    const code = String(req.params.code) as ProviderCode;
    if (!PROVIDERS.includes(code)) throw invalid();
    const a = await account(empresaId, code);
    if (a.config?.health_checked_at && Date.now() - new Date(a.config.health_checked_at).getTime() < 60_000)
      throw new HttpError(429, 'Aguarde um minuto entre verificações.');
    const status = await a.provider.healthCheck(a.context);
    if (a.config?.id)
      await getStore().update(R_GATEWAY_CONFIGS, Number(a.config.id), {
        health_status: status,
        health_checked_at: new Date().toISOString(),
        last_error: status === 'DOWN' ? 'PROVIDER_UNAVAILABLE' : null,
      });
    await audit(req, `provider ${code} health ${status}`);
    res.json({ status });
  })
);
paymentsRouter.get(
  '/methods',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req);
    const configured = await getStore().list(R_METHODS, { page: 1, pageSize: 100, filter: { empresa_id: empresaId } });
    const ready = await readiness(empresaId);
    res.json({
      methods: METHODS.map((code) => ({
        code,
        name: configured.rows.find((r) => r.code === code)?.name || code,
        enabled: configured.rows.find((r) => r.code === code)?.enabled ?? ready.methods.some((m) => m.code === code),
        settings: configured.rows.find((r) => r.code === code)?.settings || {},
        providers: ready.providers.filter((p) => p.methods.includes(code)).map((p) => p.code),
      })),
    });
  })
);
paymentsRouter.put(
  '/methods/:code',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    const code = String(req.params.code);
    const b = req.body || {};
    if (!METHODS.includes(code as (typeof METHODS)[number]) || typeof b.enabled !== 'boolean') throw invalid();
    const settings = validateConditions(b.settings || {});
    await locked(empresaId, `method:${code}`, async (tx) => {
      const old = await getStore().findOneWhere(R_METHODS, { empresa_id: empresaId, code }, tx);
      const data = { empresa_id: empresaId, code, name: code, enabled: b.enabled, settings, updated_at: new Date().toISOString() };
      if (old) await getStore().update(R_METHODS, Number(old.id), data, tx);
      else await getStore().insert(R_METHODS, data, tx);
      await audit(req, `method ${code} ${b.enabled ? 'enabled' : 'disabled'}`, old?.id || null, tx);
    });
    res.json({ ok: true });
  })
);
function validateConditions(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const b = value as Record<string, unknown>;
  const allowed = [
    'channel',
    'store',
    'channels',
    'countries',
    'currencies',
    'min',
    'max',
    'maxInstallments',
    'startHour',
    'endHour',
    'cost',
    'fallback',
    'transactionLimit',
  ];
  if (Object.keys(b).some((k) => !allowed.includes(k))) throw invalid();
  for (const k of ['min', 'max', 'maxInstallments', 'startHour', 'endHour', 'cost', 'transactionLimit'])
    if (b[k] != null && (!Number.isSafeInteger(b[k]) || Number(b[k]) < 0)) throw invalid();
  if (b.min != null && b.max != null && Number(b.min) > Number(b.max)) throw invalid();
  for (const k of ['channels', 'countries', 'currencies'])
    if (b[k] != null && (!Array.isArray(b[k]) || !(b[k] as unknown[]).every((v) => typeof v === 'string' && v.length <= 32)))
      throw invalid();
  for (const k of ['channel', 'store']) if (b[k] != null && (typeof b[k] !== 'string' || String(b[k]).length > 64)) throw invalid();
  if (b.fallback != null && typeof b.fallback !== 'boolean') throw invalid();
  return b;
}
paymentsRouter.get(
  '/routing',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    res.json(
      await getStore().list(R_ROUTING, { page: 1, pageSize: 1000, filter: { empresa_id: empresaId }, sort: 'priority', dir: 'asc' })
    );
  })
);
paymentsRouter.put(
  '/routing',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    const rules = req.body?.rules;
    if (!Array.isArray(rules) || rules.length > 100) throw invalid();
    const seen = new Set<string>();
    for (const r of rules) {
      if (
        !METHODS.includes(r.method) ||
        !PROVIDERS.includes(r.provider) ||
        !Number.isSafeInteger(r.priority) ||
        r.priority < 0 ||
        typeof r.enabled !== 'boolean'
      )
        throw invalid();
      r.conditions = validateConditions(r.conditions || {});
      const k = `${r.method}:${r.priority}`;
      if (seen.has(k)) throw invalid();
      seen.add(k);
    }
    await locked(empresaId, 'routing', async (tx) => {
      const old = await getStore().list(R_ROUTING, { page: 1, pageSize: 1000, filter: { empresa_id: empresaId } }, tx);
      // Existing rules remain as disabled records; no destructive migration or silent replacement.
      for (const o of old.rows) await getStore().update(R_ROUTING, Number(o.id), { enabled: false }, tx);
      for (const r of rules) {
        const o = old.rows.find((o) => o.method === r.method && Number(o.priority) === r.priority);
        const data = {
          empresa_id: empresaId,
          method: r.method,
          provider: r.provider,
          priority: r.priority,
          enabled: r.enabled,
          conditions: r.conditions,
          updated_at: new Date().toISOString(),
        };
        if (o) await getStore().update(R_ROUTING, Number(o.id), data, tx);
        else await getStore().insert(R_ROUTING, data, tx);
      }
      await audit(req, 'routing changed', null, tx);
    });
    res.json({ ok: true });
  })
);
for (const [path, resource] of [
  ['transactions', R_INTENTS],
  ['refunds', R_REFUNDS],
  ['reconciliation', R_SETTLEMENTS],
  ['webhooks', R_GATEWAY_WEBHOOK_EVENTS],
] as const) {
  paymentsRouter.get(
    `/${path}`,
    wrap(async (req, res) => {
      const { empresaId } = authorize(req, path !== 'transactions');
      const filter: Record<string, unknown> = { empresa_id: empresaId };
      if (req.query.status) filter.status = String(req.query.status);
      const result = await getStore().list(resource, {
        page: Math.max(1, Number(req.query.page) || 1),
        pageSize: Math.min(100, Math.max(1, Number(req.query.pageSize) || 25)),
        q: String(req.query.q || ''),
        filter,
        sort: 'id',
        dir: 'desc',
      });
      if (path === 'webhooks')
        result.rows = result.rows.map((w) => ({
          id: w.id,
          provider: w.provider,
          event_id: w.evento_id,
          signature_ok: w.assinatura_ok,
          status: w.status,
          retry_count: w.tentativas,
          payload_hash: w.payload_hash,
          correlation_id: w.correlation_id,
          received_at: w.recebido_em,
          processed_at: w.processado_em,
          error: w.erro,
        }));
      res.json(result);
    })
  );
}
// A review is resolved only by a confirmed full refund through the existing
// Payment Engine or verified full legacy refund; unproven reviews remain open.
paymentsRouter.get('/late-reviews', wrap(async (req, res) => {
  const { empresaId } = authorize(req, true);
  const filter: Record<string, unknown> = { empresa_id: empresaId };
  if (req.query.status) {
    const status = String(req.query.status);
    if (!['OPEN', 'REFUNDED'].includes(status)) throw invalid();
    filter.status = status;
  }
  const result = await getStore().list(R_LATE_REVIEWS, {
    page: Math.max(1, Math.trunc(Number(req.query.page)) || 1),
    pageSize: Math.min(100, Math.max(1, Math.trunc(Number(req.query.pageSize)) || 25)),
    sort: 'id', dir: 'desc', filter,
  });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(result);
}));
paymentsRouter.get('/late-reviews/:id', wrap(async (req, res) => {
  const { empresaId } = authorize(req, true);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid();
  const review = await getStore().findOneWhere(R_LATE_REVIEWS, { empresa_id: empresaId, id });
  if (!review) throw new HttpError(404, 'Revisão não encontrada.');
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ review });
}));
paymentsRouter.get(
  '/transactions/:id',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req);
    const id = Number(req.params.id);
    const intent = await paymentEngine.intent(empresaId, id);
    const fetch = async (r: typeof R_INTENTS) =>
      (await getStore().list(r, { page: 1, pageSize: 100, filter: { empresa_id: empresaId, payment_intent_id: id } })).rows;
    res.json({
      intent,
      attempts: (await fetch(R_ATTEMPTS)).map(({ request_cifradas: _request, ...safe }) => safe),
      operations: await fetch(R_OPERATIONS),
      refunds: await fetch(R_REFUNDS),
      // Operadores podem acompanhar o estado do pagamento, mas não os motivos
      // ou identificadores externos de uma disputa gerenciada pelo financeiro.
      disputes: (await fetch(R_DISPUTES)).map((d) => ['admin', 'gerente'].includes(currentUser(req).perfil) ? d :
        { id: d.id, payment_intent_id: d.payment_intent_id, status: d.status, amount: d.amount, created_at: d.created_at }),
      settlements: await fetch(R_SETTLEMENTS),
    });
  })
);
for (const op of ['refund', 'capture', 'cancel', 'manual-confirm'] as const)
  paymentsRouter.post(
    '/:id/' + op,
    wrap(async (req, res) => {
      const { empresaId } = authorize(req, true);
      await audit(req, `${op} authorized`, Number(req.params.id));
      res.json(
        await paymentEngine.mutate(empresaId, Number(req.params.id), op, String(req.get('Idempotency-Key') || ''), req.body?.amount)
      );
    })
  );
paymentsRouter.post(
  '/reconciliation/:id/resolve',
  wrap(async (req, res) => {
    const { empresaId } = authorize(req, true);
    const id = Number(req.params.id);
    const b = req.body || {};
    if (
      !RECONCILIATION_STATES.includes(b.status) ||
      !['MATCHED', 'PARTIAL', 'DIVERGENT', 'RESOLVED'].includes(b.status) ||
      typeof b.note !== 'string' ||
      b.note.trim().length < 8 ||
      b.note.length > 500
    )
      throw invalid();
    await locked(empresaId, `settlement:${id}`, async (tx) => {
      const old = await getStore().findOneWhere(R_SETTLEMENTS, { empresa_id: empresaId, id }, tx);
      if (!old) throw new HttpError(404, 'Liquidação não encontrada.');
      if (b.status === 'MATCHED') throw new HttpError(409, 'Conciliação MATCHED exige vínculo do repasse ao extrato bancário.');
      if (b.status === 'RESOLVED' && old.dispute_review_required === true)
        throw new HttpError(409, 'Disputa financeira pendente não pode ser encerrada por uma nota; exige revisão comprovada.');
      const changed = await getStore().tryUpdateIf(
        R_SETTLEMENTS, id, { empresa_id: empresaId, status: old.status, dispute_review_required: old.dispute_review_required ?? null },
        { status: b.status, evidence: { ...old.evidence, note: b.note, actor: currentUser(req).id }, updated_at: new Date().toISOString() }, tx
      );
      if (!changed) throw new HttpError(409, 'Liquidação mudou durante a revisão; atualize e tente novamente.');
      await audit(req, 'reconciliation reviewed', id, tx);
    });
    res.json({ ok: true });
  })
);
/**
 * Métodos de pagamento oferecidos para um carrinho, pelo Payment Engine.
 *
 * Era o endpoint público `/api/loja/payment-methods`; com a retirada da loja
 * nativa (ADR-0007) ele passou a ser AUTENTICADO: o tenant vem da sessão
 * (`contextoCheckout`), nunca de env/unicidade. O motor de cotação é o serviço
 * compartilhado preservado em `server/src/commerce/checkout.ts`.
 */
export async function checkoutMethods(req: Request, res: Response) {
  const { contextoCheckout } = await import('../../../server/src/commerce/checkout-base');
  const { empresaId } = await contextoCheckout(req);
  // Quote endpoint never accepts a browser price: use the existing cart pricing/freight pipeline.
  const { quotePaymentMethods } = await import('../../../server/src/commerce/checkout');
  res.setHeader('Cache-Control', 'no-store');
  res.json(await quotePaymentMethods(empresaId, req));
}
