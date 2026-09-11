import { createHash } from 'node:crypto';

import type { RuntimeApi } from '@aglit-ai/types';
type ChatViewedUpdateState = RuntimeApi.ChatViewedUpdateState;
import type { FileStorageManager } from '../core/file-storage-manager';

export type ViewedUpdateScope = {
  deviceId: string;
  workspaceId: string;
  agentId: string;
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
  const parts = [scope.deviceId, scope.workspaceId, scope.agentId, scope.sessionId];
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

  async recordUpdate(
    scope: ViewedUpdateScope,
    update: { id: string; occurredAt: string }
  ): Promise<string> {
    const occurredAt = Date.parse(update.occurredAt);
    if (!update.id.trim() || !Number.isFinite(occurredAt) || occurredAt < 0) {
      throw new Error('Persisted meaningful update identity required');
    }
    const revision = `${String(occurredAt).padStart(16, '0')}:${digest(update.id)}`;
    await this.storage.put(namespace(scope), `update:${revision}`, true);
    return this.latestRevision(namespace(scope));
  }

  private async latestRevision(database: string): Promise<string> {
    const revisions = (await this.storage.list(database, 'update:')).sort();
    const timestamp = revisions.at(-1)?.slice(7, 23);
    return timestamp
      ? timestamp + ':' + digest(revisions.filter(key => key.startsWith('update:' + timestamp)))
      : '';
  }

  async read(scope: ViewedUpdateScope, participantEmail: string): Promise<ChatViewedUpdateState> {
    const database = namespace(scope);
    const participantKey = participantReceiptKey(participantEmail);
    const latestRevision = await this.latestRevision(database);
    const suffix = `${participantKey}:${latestRevision ?? 'empty'}`;
    const viewed =
      latestRevision === '' || (await this.storage.get(database, `view:${suffix}`)) === true;
    const closed = viewed && (await this.storage.get(database, `close:${suffix}`)) === true;
    return { participantKey, latestRevision, viewed, closed, canClose: viewed };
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
      throw new ViewedUpdateConflict('A newer update must be opened first');
    }
    if (action === 'close' && !before.canClose) {
      throw new ViewedUpdateConflict('Open this update before closing it');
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
