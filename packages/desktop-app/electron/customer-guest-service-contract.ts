import type { IncomingMessage, ServerResponse } from 'node:http';

/** Private metadata only: one x-aglit-guest-session-id names an independently
 * observed active native job. It grants no browser action or account access. */
export const customerGuestBrowserHealthPath = '/health/browser';

/** Native supervisor capabilities. No root, generation, account or agent selector
 * can arrive from a renderer, environment variable or release manifest. */
export interface CustomerGuestRuntimeWorkerLease {
  readonly generationId: string;
  readonly source: string;
  readonly workerExports: Readonly<Record<string, unknown>>;
  readonly geminiWorkerPath: string;
  assertCurrent(): void;
  release(): void;
}
export interface CustomerGuestServiceCapabilities {
  acquireRuntimeWorker(): Promise<CustomerGuestRuntimeWorkerLease>;
  getSelectedRuntime(): Readonly<{ generationId: string; source: string }> | null;
  /** Native SDK owner/session and actual live invocation/PID-tree observation.
   * A caller session ID is lookup only; unknown never terminates old work. */
  observeRuntimeJob(sessionId: string): Promise<CustomerGuestRuntimeJobObservation>;
}
export type CustomerGuestRuntimeJobObservation = Readonly<
  { state: 'active'; jobId: string; generationId: string } |
  { state: 'inactive' | 'revoked' | 'unknown' }
>;
export type CustomerGuestWorkerProvider = 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity';
/** Syntax admission only. Native owner/VM/account custody still authorizes use. */
export function isCustomerGuestWorkerProvider(value: unknown, platform: 'mac' | 'windows'): value is CustomerGuestWorkerProvider {
  return typeof value === 'string' && (['codex', 'grok', 'gemini', 'claude'].includes(value) ||
    platform === 'mac' && ['muse', 'antigravity'].includes(value));
}
export interface CustomerGuestWorkerBinding {
  installationId: string; vmId: string; enrollmentRevision: string;
  provider: CustomerGuestWorkerProvider; accountId: string; model: string;
}
export interface CustomerGuestModelWorker {
  kind: 'customer-mac-guest-model-worker-v1' | 'customer-windows-guest-model-worker-v1';
  readonly binding: Readonly<CustomerGuestWorkerBinding>;
  readonly requestBodyDeadlineMs: 15000;
  readonly maxRequestBytes: 1048576;
  /** Settles only after stream and provider/child cleanup for this request. */
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  close(): Promise<void>;
}
export interface CustomerGuestWorkerComposition {
  readonly signal: AbortSignal;
  /** Exact verified, held same-generation child asset. Retained through drain. */
  readonly geminiWorkerPath: string;
  /** This native closure checks the actual admitted request and private token.
   * It is not a claimed account, role, worker generation or browser-proof bit. */
  admitBrokerRequest(request: IncomingMessage): Promise<void>;
}
export type CustomerGuestModelWorkerFactory = (composition: CustomerGuestWorkerComposition) => Promise<CustomerGuestModelWorker | null>;
export interface CustomerGuestService {
  assertOwner(): Promise<void>;
  resolveCanaryAgent(): Promise<string>;
  readonly environment: Readonly<Record<string, string>>;
  close(): Promise<void>;
}
