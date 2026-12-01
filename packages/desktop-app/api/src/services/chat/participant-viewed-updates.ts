import { createHash } from 'node:crypto';

import type { RuntimeApi } from '@aglit-ai/types';
type ChatViewedUpdateState = RuntimeApi.ChatViewedUpdateState;
import type { FileStorageManager } from '../core/file-storage-manager';

export type ViewedUpdateScope = {
  deviceId: string;
  employeeId: string;
  sessionId: string;
};

type Storage = Pick<FileStorageManager, 'get' | 'put' | 'list' | 'listLatestGroup'>;
// `update:` plus the zero-padded 16-digit timestamp; updates in the same
// millisecond share this prefix and together identify one revision.
const UPDATE_PREFIX = 'update:';
const UPDATE_GROUP_LENGTH = UPDATE_PREFIX.length + 16;
// An older generation can still append to the previous journal during an update,
// so recheck it periodically instead of on every read.
const ADOPTION_RECHECK_MS = 5 * 60_000;
const MAX_ADOPTED_JOURNALS = 2000;
// Shared per storage: notification publishing creates a new instance per event.
const adoptedJournals = new WeakMap<object, Map<string, number>>();
const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const participantReceiptKey = (email: string): string => {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@'))
    throw new Error('Authenticated participant required');
  return digest(['participant', normalized]);
};

const namespace = (scope: ViewedUpdateScope): string => {
  const parts = [scope.deviceId, scope.employeeId, scope.sessionId];
  if (parts.some(part => !part.trim())) throw new Error('Explicit chat scope required');
  return `chat-viewed-updates/${digest(parts)}`;
};

export class ViewedUpdateConflict extends Error {
  readonly status = 409;
}

/**
 * Device-persisted revision/receipt state. Immutable per-revision keys avoid lost
 * acknowledgements when separate runtime generations or participants write at once.
 * This stores revision identities only; the existing conversation and notification
 * journal remain the business history. No read path acknowledges an update.
 */
export class ParticipantViewedUpdates {
  constructor(private readonly storage: Storage) {}

  private readonly prepared = new Map<string, Promise<void>>();

  private async prepare(scope: ViewedUpdateScope): Promise<string> {
    const database = namespace(scope);
    let adopted = adoptedJournals.get(this.storage);
    if (!adopted) adoptedJournals.set(this.storage, adopted = new Map());
    const journals = adopted;
    const adoptedAt = journals.get(database);
    if (adoptedAt !== undefined && performance.now() - adoptedAt < ADOPTION_RECHECK_MS) return database;
    let pending = this.prepared.get(database);
    if (!pending) {
      pending = (async () => {
        const configuredStorage = this.storage as Partial<FileStorageManager>;
        if (typeof configuredStorage.getFullFilePath !== 'function') return;
        const { getConfiguredTeamId } = await import('../remote/configured-team');
        const configurationId = await getConfiguredTeamId(configuredStorage as FileStorageManager);
        if (!configurationId) return;
        // Adopt the old opaque journal using trusted configuration only. Saved
        // chat/task fields and caller hints cannot select a historical journal.
        const previous = `chat-viewed-updates/${digest([
          scope.deviceId, configurationId, scope.employeeId, scope.sessionId,
        ])}`;
        const keys = await this.storage.list(previous);
        if (keys.length > 5000) throw new Error('Chat receipt migration exceeds its bounded journal');
        for (const key of keys) {
          if (!/^(update|view|close):/.test(key)) continue;
          if (await this.storage.get(database, key) !== null) continue;
          const value = await this.storage.get(previous, key);
          if (typeof value === 'boolean') await this.storage.put(database, key, value);
        }
        // Failed or not-yet-enrolled checks never reach here, so they retry.
        journals.delete(database);
        journals.set(database, performance.now());
        if (journals.size > MAX_ADOPTED_JOURNALS) journals.delete(journals.keys().next().value!);
      })();
      this.prepared.set(database, pending);
      pending.catch(() => this.prepared.delete(database));
    }
    try {
      await pending;
      return database;
    } finally {
      this.prepared.delete(database);
    }
  }

  async recordUpdate(
    scope: ViewedUpdateScope,
    update: { id: string; occurredAt: string }
  ): Promise<void> {
    const occurredAt = Date.parse(update.occurredAt);
    if (!update.id.trim() || !Number.isFinite(occurredAt) || occurredAt < 0) {
      throw new Error('Persisted meaningful update identity required');
    }
    const revision = `${String(occurredAt).padStart(16, '0')}:${digest(update.id)}`;
    const database = await this.prepare(scope);
    await this.storage.put(database, `update:${revision}`, true);
  }

  private async latestRevision(database: string): Promise<string> {
    const revisions = await this.storage.listLatestGroup(database, UPDATE_PREFIX, UPDATE_GROUP_LENGTH);
    const timestamp = revisions.at(-1)?.slice(UPDATE_PREFIX.length, UPDATE_GROUP_LENGTH);
    return timestamp ? timestamp + ':' + digest(revisions) : '';
  }

  async read(scope: ViewedUpdateScope, participantEmail: string): Promise<ChatViewedUpdateState> {
    const participantKey = participantReceiptKey(participantEmail);
    const database = await this.prepare(scope);
    const latestRevision = await this.latestRevision(database);
    const suffix = `${participantKey}:${latestRevision ?? 'empty'}`;
    const closed = (await this.storage.get(database, `close:${suffix}`)) === true;
    const viewed =
      latestRevision === '' ||
      closed ||
      (await this.storage.get(database, `view:${suffix}`)) === true;
    return { participantKey, latestRevision, viewed, closed, canClose: true };
  }

  async interact(
    scope: ViewedUpdateScope,
    participantEmail: string,
    action: 'view' | 'close',
    revision: string
  ): Promise<ChatViewedUpdateState> {
    if (action !== 'view' && action !== 'close') throw new Error('Explicit interaction required');
    const before = await this.read(scope, participantEmail);
    if (before.latestRevision !== revision) {
      throw new ViewedUpdateConflict('A newer update arrived');
    }
    if (action === 'view') {
      await this.storage.put(namespace(scope), `close:${before.participantKey}:${revision}`, false);
    }
    const key = `${action}:${before.participantKey}:${revision ?? 'empty'}`;
    await this.storage.put(namespace(scope), key, true);
    // A concurrent meaningful update remains unread; never mark a revision that
    // was not supplied by the explicit interaction as viewed or closed.
    return this.read(scope, participantEmail);
  }
}
