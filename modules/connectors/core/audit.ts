/**
 * Gancho de auditoria do módulo de conectores.
 *
 * No commerce as conexões eram registradas em `prisma.auditLog`. O ERP já
 * tem a própria trilha encadeada (`server/src/auditChain.ts`), e o módulo
 * não deve conhecê-la: o servidor injeta a função no boot
 * (`server/src/connectors.ts`) e o módulo só a chama.
 *
 * A auditoria NUNCA derruba uma operação: falha nela é registrada no log
 * e a conexão/ingestão segue — o contrário transformaria um problema de
 * observabilidade em perda de credencial.
 */

import type { ConnectorProviderName } from './providers';

export interface ConnectorAuditEntry {
  /** Ex.: `MERCADOLIVRE_CONNECTED`, `NUVEMSHOP_DISCONNECTED`. */
  action: string;
  usuarioId: number;
  provider: ConnectorProviderName;
  /** Id da linha de `connectors` afetada, quando houver. */
  connectorId?: string | null;
  /** Empresa explicitamente validada pela camada de serviço, usada quando não há linha de conexão (ex.: desconexão idempotente). */
  empresaId?: number | null;
  /** Metadados NÃO SECRETOS (ids públicos, contadores). */
  metadata?: Record<string, unknown>;
}

export type ConnectorAuditLogger = (entry: ConnectorAuditEntry) => void | Promise<void>;

export class ConnectorAuditTenantResolutionError extends Error {
  readonly code = 'CONNECTOR_AUDIT_TENANT_UNRESOLVED';
}

/**
 * Resolve the tenant from the connection row, never from the user's default
 * company. Only the read is retried; the audit INSERT is attempted once to
 * avoid duplicate chain entries after an ambiguous network failure.
 */
export async function resolverEmpresaAuditConector(
  entry: Pick<ConnectorAuditEntry, 'connectorId' | 'usuarioId' | 'empresaId'>,
  lookup: (connectorId: string, usuarioId: number) => Promise<number | null>,
): Promise<number> {
  const connectorId = entry.connectorId?.trim();
  if (!connectorId) {
    const empresaExplicita = Number(entry.empresaId);
    if (Number.isSafeInteger(empresaExplicita) && empresaExplicita > 0) return empresaExplicita;
    throw new ConnectorAuditTenantResolutionError('Auditoria sem connectorId e sem empresa validada; não é seguro inferir o tenant.');
  }
  let ultimoErro: unknown;
  for (let tentativa = 1; tentativa <= 3; tentativa += 1) {
    try {
      const empresaId = await lookup(connectorId, entry.usuarioId);
      if (!Number.isSafeInteger(empresaId) || Number(empresaId) <= 0) {
        throw new ConnectorAuditTenantResolutionError('Conector não encontrado para o responsável informado.');
      }
      return Number(empresaId);
    } catch (error) {
      if (error instanceof ConnectorAuditTenantResolutionError) throw error;
      ultimoErro = error;
      if (tentativa < 3) await new Promise((resolve) => setTimeout(resolve, 50 * tentativa));
    }
  }
  throw new Error(
    `Falha transitória ao resolver empresa da conexão após 3 tentativas: ${ultimoErro instanceof Error ? ultimoErro.message : String(ultimoErro)}`
  );
}

let logger: ConnectorAuditLogger | null = null;

export function setConnectorAuditLogger(fn: ConnectorAuditLogger | null): void {
  logger = fn;
}

/** Registra uma entrada de auditoria — "best effort", nunca lança. */
export async function auditConnector(entry: ConnectorAuditEntry): Promise<void> {
  if (!logger) return;
  try {
    await logger(entry);
  } catch (error) {
    console.warn('⚠️  Auditoria de conector indisponível:', error instanceof Error ? error.message : error);
  }
}
