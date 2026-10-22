import { randomUUID } from 'node:crypto';

import type { LocalAccountReference } from './local-account-vault.js';
import type { LocalModelSessionGrant } from './local-model-dispatch-contract.js';

export type LocalModelGrantAuthority<Principal> = {
  authorize: (principal: Principal, sessionId: string) => string | null;
  resolveSessionOwner: (sessionId: string) => string | null;
  resolveAccount: (ownerId: string, accountId: string) => LocalAccountReference | null;
  now?: () => number;
};

export class LocalModelGrantStore<Principal> {
  private readonly grants = new Map<string, LocalModelSessionGrant>();
  private readonly now: () => number;

  constructor(private readonly authority: LocalModelGrantAuthority<Principal>) {
    this.now = authority.now ?? Date.now;
  }

  issue(principal: Principal, sessionId: string, accountId: string, model: string, lifetimeMs: number) {
    const now = this.now();
    if (!sessionId || !accountId || !model || !Number.isFinite(now) ||
        !Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 300_000) {
      throw new Error('Local model grant unavailable.');
    }
    this.prune(now);
    if (this.grants.size >= 1024) throw new Error('Local model grant unavailable.');
    try {
      const ownerId = this.authority.authorize(principal, sessionId);
      if (!ownerId || this.authority.resolveSessionOwner(sessionId) !== ownerId) {
        throw new Error('Local model grant unavailable.');
      }
      const account = this.authority.resolveAccount(ownerId, accountId);
      if (!account || account.id !== accountId ||
          (account.provider !== 'codex' && account.provider !== 'grok' && account.provider !== 'muse' &&
            account.provider !== 'antigravity' && account.provider !== 'claude') || !account.models.includes(model)) {
        throw new Error('Local model grant unavailable.');
      }
      const id = randomUUID();
      const grant: LocalModelSessionGrant = {
        ownerId, sessionId, provider: account.provider, accountId, model,
        expiresAt: now + lifetimeMs,
      };
      this.grants.set(id, grant);
      return { id, grant: { ...grant } };
    } catch {
      throw new Error('Local model grant unavailable.');
    }
  }

  resolve(grantId: string): LocalModelSessionGrant | null {
    const grant = this.grants.get(grantId);
    if (!grant) return null;
    try {
      const now = this.now();
      if (!Number.isFinite(now) || grant.expiresAt <= now ||
          this.authority.resolveSessionOwner(grant.sessionId) !== grant.ownerId) {
        this.grants.delete(grantId);
        return null;
      }
      const account = this.authority.resolveAccount(grant.ownerId, grant.accountId);
      if (!account || account.id !== grant.accountId ||
          account.provider !== grant.provider || !account.models.includes(grant.model)) {
        this.grants.delete(grantId);
        return null;
      }
      return { ...grant };
    } catch {
      return null;
    }
  }

  revoke(grantId: string): void { this.grants.delete(grantId); }

  revokeSession(sessionId: string): void {
    for (const [id, grant] of this.grants) {
      if (grant.sessionId === sessionId) this.grants.delete(id);
    }
  }

  clear(): void { this.grants.clear(); }

  private prune(now: number): void {
    for (const [id, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(id);
    }
  }
}
