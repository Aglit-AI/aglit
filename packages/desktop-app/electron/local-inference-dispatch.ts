import { randomUUID } from 'crypto';
import {
  buildLocalModelDispatchSigningInput,
  type LocalModelSessionGrant,
} from '../../model-proxy-service/src/local-model-dispatch-contract';

export class LocalInferenceDispatchDenied extends Error {
  constructor() {
    super('Local inference dispatch unavailable');
  }
}

type Dependencies = {
  // Main-process capability supplied only after protected signer custody succeeds.
  // This adapter cannot provision keys or authenticate a caller.
  sign?: (canonical: string) => Buffer;
  resolveGrant: (
    id: string
  ) => LocalModelSessionGrant | null | Promise<LocalModelSessionGrant | null>;
  now?: () => number;
};

type Active = { controller: AbortController; timer: ReturnType<typeof setTimeout> };

/** Held internal adapter. Never expose prepare/revoke through unauthenticated IPC/HTTP. */
export class LocalInferenceDispatch {
  private readonly workerId = randomUUID();
  private readonly active = new Map<string, Set<Active>>();
  private readonly revoked = new Set<string>();
  private readonly now: () => number;
  private closed = false;

  constructor(private readonly dependencies: Dependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  async prepare(input: {
    // Obtained by the trusted transport from the consolidated authorization boundary,
    // never copied from a request body or claimed guest identity.
    ownerId: string;
    sessionId: string;
    grantId: string;
    path: '/v1/responses' | '/v1/chat/completions';
    body: Buffer;
  }) {
    const deny = () => {
      throw new LocalInferenceDispatchDenied();
    };
    if (
      this.closed ||
      !this.dependencies.sign ||
      this.revoked.has(input.grantId) ||
      Object.keys(input).some(
        key => !['ownerId', 'sessionId', 'grantId', 'path', 'body'].includes(key)
      ) ||
      !input.ownerId ||
      !input.sessionId ||
      !input.grantId ||
      !['/v1/responses', '/v1/chat/completions'].includes(input.path) ||
      !Buffer.isBuffer(input.body) ||
      input.body.length > 1024 * 1024
    )
      deny();
    // Freeze the bytes before awaiting grant resolution; transport must send this copy.
    const body = Buffer.from(input.body);
    const { ownerId, sessionId, grantId, path } = input;
    let model: unknown;
    try {
      model = JSON.parse(body.toString('utf8')).model;
    } catch {
      deny();
    }
    let grant: LocalModelSessionGrant | null;
    try {
      grant = await this.dependencies.resolveGrant(grantId);
    } catch {
      return deny();
    }
    const timestamp = this.now();
    if (
      this.closed ||
      this.revoked.has(grantId) ||
      !grant ||
      !Number.isFinite(timestamp) ||
      grant.ownerId !== ownerId ||
      grant.sessionId !== sessionId ||
      !grant.accountId ||
      !['codex', 'grok'].includes(grant.provider) ||
      !grant.model ||
      grant.model !== model ||
      !Number.isFinite(grant.expiresAt) ||
      grant.expiresAt <= timestamp ||
      grant.expiresAt > timestamp + 5 * 60 * 1000
    )
      return deny();
    const unsigned = buildLocalModelDispatchSigningInput({
      method: 'POST',
      path,
      timestamp: new Date(timestamp).toISOString(),
      nonce: randomUUID(),
      workerId: this.workerId,
      body,
      ownerId,
      sessionId,
      grantId,
    });
    let signature: Buffer;
    try {
      signature = this.dependencies.sign!(unsigned.canonical);
    } catch {
      return deny();
    }
    if (
      !Buffer.isBuffer(signature) ||
      !signature.length ||
      this.closed ||
      this.revoked.has(grantId) ||
      grant.expiresAt <= this.now() ||
      Array.from(this.active.values()).reduce((count, entries) => count + entries.size, 0) >= 32
    ) {
      return deny();
    }
    const controller = new AbortController();
    const entry: Active = {
      controller,
      timer: setTimeout(() => this.revoke(grantId), grant.expiresAt - this.now()),
    };
    entry.timer.unref?.();
    const entries = this.active.get(grantId) ?? new Set<Active>();
    entries.add(entry);
    this.active.set(grantId, entries);
    // Always release in transport finally after the response body/stream finishes.
    const release = () => {
      clearTimeout(entry.timer);
      entries.delete(entry);
      if (!entries.size && this.active.get(grantId) === entries) this.active.delete(grantId);
    };
    return {
      body,
      headers: Object.freeze({
        ...unsigned.headers,
        'x-aglit-request-signature': signature.toString('base64'),
      }),
      signal: controller.signal,
      release,
    };
  }

  revoke(grantId: string): void {
    if (this.closed) return;
    // Mark before abort events so reentrant dispatch cannot reopen a revoked grant.
    this.revoked.add(grantId);
    const entries = this.active.get(grantId);
    this.active.delete(grantId);
    if (entries)
      for (const entry of entries) {
        clearTimeout(entry.timer);
        entry.controller.abort();
      }
    // Fail closed rather than allowing unlimited retained revocation state.
    if (this.revoked.size >= 1024) this.dispose();
  }

  dispose(): void {
    this.closed = true;
    for (const entries of this.active.values())
      for (const entry of entries) {
        clearTimeout(entry.timer);
        entry.controller.abort();
      }
    this.active.clear();
    this.revoked.clear();
  }
}
