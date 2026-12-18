import type { IncomingMessage, ServerResponse } from 'node:http';

/** Private metadata only: one x-aglit-guest-session-id names an independently
 * observed active native job. It grants no browser action or account access. */
export const customerGuestBrowserHealthPath = '/health/browser';

/** Private source-development access-only handoff. The native broker's active
 * job permit and selected original account authorize it; these fields do not. */
export const customerDevelopmentCodexAuthPath = '/backend-api/codex/development-auth-tokens';
export type CustomerDevelopmentCodexAuthRequest =
  { refresh: false; expectedAccountId: null } | { refresh: true; expectedAccountId: string };
export type CustomerDevelopmentCodexAuthTokens = { accessToken: string; chatgptAccountId: string };
export function parseCustomerDevelopmentCodexAuthRequest(value: unknown): CustomerDevelopmentCodexAuthRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'expectedAccountId,refresh')
    throw new Error('Closed development Codex credential request required');
  const request = value as CustomerDevelopmentCodexAuthRequest;
  if (request.refresh === false && request.expectedAccountId === null) return request;
  if (request.refresh === true && typeof request.expectedAccountId === 'string' &&
      /^[^\x00-\x20\x7f]{1,256}$/.test(request.expectedAccountId)) return request;
  throw new Error('Closed development Codex credential request required');
}
export function parseCustomerDevelopmentCodexAuthTokens(value: unknown): CustomerDevelopmentCodexAuthTokens {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'accessToken,chatgptAccountId')
    throw new Error('Closed development Codex access token response required');
  const tokens = value as CustomerDevelopmentCodexAuthTokens;
  if (typeof tokens.accessToken !== 'string' || !/^[^\x00-\x20\x7f]{1,65536}$/.test(tokens.accessToken) ||
      typeof tokens.chatgptAccountId !== 'string' || !/^[^\x00-\x20\x7f]{1,256}$/.test(tokens.chatgptAccountId))
    throw new Error('Closed development Codex access token response required');
  return tokens;
}

/** Native supervisor capabilities. No root, generation, account or agent selector
 * can arrive from a renderer, environment variable or release manifest. */
export interface CustomerGuestRuntimeWorkerLease {
  readonly generationId: string;
  readonly source: string;
  readonly workerExports: Readonly<Record<string, unknown>>;
  assertCurrent(): void;
  release(): Promise<void>;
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
export type CustomerGuestWorkerProvider = 'codex' | 'grok' | 'claude' | 'muse' | 'antigravity';
/** Syntax admission only. Native owner/VM/account custody still authorizes use. */
export function isCustomerGuestWorkerProvider(value: unknown, platform: 'mac' | 'windows'): value is CustomerGuestWorkerProvider {
  return typeof value === 'string' && (['codex', 'grok', 'claude', 'muse'].includes(value) ||
    platform === 'mac' && value === 'antigravity');
}
export interface CustomerGuestWorkerBinding {
  installationId: string; vmId: string; enrollmentRevision: string;
  provider: CustomerGuestWorkerProvider; accountId: string; model: string;
}
// A managed pool request is authorized per session and model. It carries no local account.
export type CustomerGuestPoolBinding = Pick<CustomerGuestWorkerBinding, 'installationId' | 'vmId' | 'enrollmentRevision'> & {
  readonly poolOnly: true;
};
// Responses can include a transcript and several base64 desktop screenshots.
// Only authenticated inference POSTs get this allowance. Other routes retain
// their existing budgets and older workers keep their advertised limit.
export const guestInferenceMaxBytes = 16_777_216;

export function rejectOversizeGuestRequest(request: IncomingMessage, response: ServerResponse, limit: number) {
  response.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
  response.end(JSON.stringify({ error: {
    code: 'request_too_large', type: 'invalid_request_error',
    message: 'This request exceeds the guest model limit of ' + (limit / 1_048_576) +
      ' MiB. Reduce attachments or start a new chat with a shorter history.',
  } }));
  request.resume();
}

export async function readGuestInferenceBody(request: IncomingMessage, response: ServerResponse) {
  let size = 0;
  const chunks: Buffer[] = [];
  // Preserve the response socket on early return, including chunked input.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > guestInferenceMaxBytes) {
      rejectOversizeGuestRequest(request, response, guestInferenceMaxBytes);
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export interface CustomerGuestModelWorker {
  kind: 'customer-mac-guest-model-worker-v1' | 'customer-windows-guest-model-worker-v1';
  readonly binding: Readonly<CustomerGuestWorkerBinding | CustomerGuestPoolBinding>;
  readonly requestBodyDeadlineMs: 15000;
  readonly maxRequestBytes: 1048576;
  readonly maxInferenceBytes?: typeof guestInferenceMaxBytes;
  /** Settles only after stream and provider/child cleanup for this request. */
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  close(): Promise<void>;
}
export interface CustomerGuestWorkerComposition {
  /** Older supervisors only understand local-account bindings. */
  readonly supportsPoolOnly?: true;
  readonly signal: AbortSignal;
  /** This native closure checks the actual admitted request and private token.
   * It is not a claimed account, role, worker generation or browser-proof bit. */
  admitBrokerRequest(request: IncomingMessage): Promise<void>;
}
export type CustomerGuestModelWorkerFactory = (composition: CustomerGuestWorkerComposition) => Promise<CustomerGuestModelWorker | null>;
export interface CustomerGuestService {
  assertOwner(): Promise<void>;
  resolveCanaryAgent(purpose?: 'runtime-job'): Promise<string>;
  readonly environment: Readonly<Record<string, string>>;
  close(): Promise<void>;
}
