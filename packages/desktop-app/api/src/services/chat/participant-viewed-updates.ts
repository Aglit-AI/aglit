import { createHash } from 'node:crypto';

import type { RuntimeApi } from '@aglit-ai/types';
type ChatViewedUpdateState = RuntimeApi.ChatViewedUpdateState;
import type { FileStorageManager } from '../core/file-storage-manager';

export type ViewedUpdateScope = {
  deviceId: string;
  employeeId: string;
  sessionId: string;
};

type Storage = Pick<FileStorageManager, 'get' | 'put' | 'list'>;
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
    let pending = this.prepared.get(database);
    if (!pending) {
      pending = (async () => {
        const configuredStorage = this.storage as Partial<FileStorageManager>;
        if (typeof configuredStorage.getFullFilePath !== 'function') return;
        const { getConfiguredTeamId } = await import('../tool/first-party-providers/system/tools/workspace-scope');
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
      })();
      this.prepared.set(database, pending);
      pending.catch(() => this.prepared.delete(database));
    }
    try {
      await pending;
      return database;
    } finally {
      // An older in-flight generation can still append immutable revisions.
      this.prepared.delete(database);
    }
  }

  async recordUpdate(
    scope: ViewedUpdateScope,
    update: { id: string; occurredAt: string }
  ): Promise<string> {
    const occurredAt = Date.parse(update.occurredAt);
    if (!update.id.trim() || !Number.isFinite(occurredAt) || occurredAt < 0) {
      throw new Error('Persisted meaningful update identity required');
    }
    const revision = `${String(occurredAt).padStart(16, '0')}:${digest(update.id)}`;
    const database = await this.prepare(scope);
    await this.storage.put(database, `update:${revision}`, true);
    return this.latestRevision(database);
  }

  private async latestRevision(database: string): Promise<string> {
    const revisions = (await this.storage.list(database, 'update:')).sort();
    const timestamp = revisions.at(-1)?.slice(7, 23);
    return timestamp
      ? timestamp + ':' + digest(revisions.filter(key => key.startsWith('update:' + timestamp)))
      : '';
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
