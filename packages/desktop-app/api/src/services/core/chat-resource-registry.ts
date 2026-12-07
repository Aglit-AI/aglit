import { createHash, randomUUID } from 'crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import * as path from 'path';
import { PathManager } from '../../utils/path-manager';

export type ChatResourceKind = 'terminal' | 'browser-tab' | 'automation-session' |
  'live-stream' | 'capture-helper' | 'background-process' | 'provider-process';
export interface ChatResourceOwner {
  employeeId: string;
  sessionId: string;
  taskId?: string;
  ticketId?: string;
}
export interface ChatResourceRecord extends ChatResourceOwner {
  version: 1;
  kind: ChatResourceKind;
  resourceId: string;
  openedAt: number;
  /** Activity sampled at most once every five seconds to bound PTY-output I/O. */
  lastUsedAt: number;
}

/** Device-profile inventory, not authorization to close a resource. Persisted IDs
 * can be stale after restart; cleanup must revalidate live ownership and safety.
 * One atomic file per resource avoids rewriting other chats' records.
 */
export class ChatResourceRegistry {
  private readonly lastPersisted = new Map<string, ChatResourceRecord>();
  private readonly directory: () => string;
  constructor(directory: () => string) { this.directory = directory; }

  private file(kind: ChatResourceKind, resourceId: string): string {
    if (!resourceId.trim()) throw new Error('Resource ID is required');
    const key = createHash('sha256').update(JSON.stringify([kind, resourceId])).digest('hex');
    return path.join(this.directory(), `${key}.json`);
  }
  private read(file: string): ChatResourceRecord | undefined {
    try {
      const record: ChatResourceRecord = JSON.parse(readFileSync(file, 'utf8'));
      if (record.version !== 1 || !record.employeeId || !record.sessionId ||
          !record.kind || !record.resourceId || !Number.isFinite(record.openedAt) ||
          !Number.isFinite(record.lastUsedAt)) throw new Error('Invalid chat resource record');
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error; // Preserve corrupt records; never infer cleanup authority.
    }
  }
  private ownerFields(owner: ChatResourceOwner): ChatResourceOwner {
    // Callers may pass invocation objects. Persist attribution only, never prompts,
    // connection data, callbacks or other invocation-private fields.
    return { employeeId: owner.employeeId, sessionId: owner.sessionId,
      ...(owner.taskId ? {taskId: owner.taskId} : {}),
      ...(owner.ticketId ? {ticketId: owner.ticketId} : {}) };
  }
  private assertOwner(record: ChatResourceRecord, owner: ChatResourceOwner): void {
    if (record.employeeId !== owner.employeeId || record.sessionId !== owner.sessionId) {
      throw new Error('Resource belongs to another employee or chat');
    }
  }
  private write(file: string, record: ChatResourceRecord): void {
    mkdirSync(this.directory(), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
      this.lastPersisted.set(file, record);
    } finally {
      try { unlinkSync(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  register(kind: ChatResourceKind, resourceId: string, owner: ChatResourceOwner,
    openedAt = Date.now()): void {
    if (!owner.employeeId?.trim() || !owner.sessionId?.trim() || !Number.isFinite(openedAt)) {
      throw new Error('Authenticated employee, chat and timestamp are required');
    }
    const file = this.file(kind, resourceId), previous = this.read(file);
    if (previous) this.assertOwner(previous, owner);
    this.write(file, { ...previous, ...this.ownerFields(owner), version: 1, kind, resourceId,
      openedAt: previous?.openedAt ?? openedAt,
      lastUsedAt: Math.max(previous?.lastUsedAt ?? openedAt, Date.now()) });
  }
  annotate(kind: ChatResourceKind, resourceId: string, owner: ChatResourceOwner): void {
    const file = this.file(kind, resourceId), record = this.read(file);
    if (!record) return; // An asynchronous lookup must not resurrect a closed resource.
    this.assertOwner(record, owner);
    this.write(file, { ...record, ...this.ownerFields(owner) });
  }
  touch(kind: ChatResourceKind, resourceId: string, owner: ChatResourceOwner): void {
    const file = this.file(kind, resourceId), now = Date.now();
    const cached = this.lastPersisted.get(file);
    if (cached) this.assertOwner(cached, owner);
    if (cached && now - cached.lastUsedAt < 5000) return;
    const record = this.read(file);
    if (!record) return;
    this.assertOwner(record, owner);
    this.write(file, { ...record, lastUsedAt: Math.max(record.lastUsedAt, now) });
  }
  unregister(kind: ChatResourceKind, resourceId: string, owner: ChatResourceOwner): void {
    const file = this.file(kind, resourceId), record = this.read(file);
    if (!record) return;
    this.assertOwner(record, owner);
    unlinkSync(file);
    this.lastPersisted.delete(file);
  }
  /** Return true only for a newly created inventory entry. Hot frame/output
   * observations do no filesystem work inside the activity sampling window. */
  observe(kind: ChatResourceKind, resourceId: string, owner: ChatResourceOwner): boolean {
    const file = this.file(kind, resourceId), cached = this.lastPersisted.get(file);
    if (cached && Date.now() - cached.lastUsedAt < 5000) {
      this.assertOwner(cached, owner);
      return false;
    }
    if (this.read(file)) { this.touch(kind, resourceId, owner); return false; }
    this.register(kind, resourceId, owner);
    return true;
  }
  list(): ChatResourceRecord[] {
    let files: string[];
    try { files = readdirSync(this.directory()); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return files.filter(file => /^[a-f0-9]{64}\.json$/.test(file))
      .map(file => this.read(path.join(this.directory(), file)))
      .filter((record): record is ChatResourceRecord => !!record);
  }
}

export const chatResourceRegistry = new ChatResourceRegistry(
  () => path.join(PathManager.getUserDataPath(), 'chat-resources')
);


/** Observe resources only at their owning service, after successful creation.
 * This inventory never treats a browser claim, app window or persisted PID as
 * permission to terminate a human/shared resource.
 */
export function trackChatResource(kind: ChatResourceKind, resourceId: string,
  owner: ChatResourceOwner, ended = false): void {
  try {
    if (ended) { chatResourceRegistry.unregister(kind, resourceId, owner); return; }
    if (chatResourceRegistry.observe(kind, resourceId, owner))
      void enrichChatResource(kind, resourceId, owner);
  } catch (error) {
    console.warn('[ChatResourceRegistry] Unable to record resource lifecycle:', error);
  }
}

async function enrichChatResource(kind: ChatResourceKind, resourceId: string,
  owner: ChatResourceOwner): Promise<void> {
  try {
    const { container } = await import('tsyringe');
    const { TaskService } = await import('../task/task-service');
    const task = await container.resolve(TaskService).resolveTaskBySessionId(owner.sessionId);
    if (!task) return;
    const ticketId = (task as unknown as Record<string, unknown>).ticketId;
    chatResourceRegistry.annotate(kind, resourceId, { ...owner, taskId: task.id,
      ...(typeof ticketId === 'string' ? { ticketId } : {}) });
  } catch (error) {
    console.warn('[ChatResourceRegistry] Unable to resolve resource task metadata:', error);
  }
}
