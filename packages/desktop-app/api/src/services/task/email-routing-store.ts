import { canonicalStoredEmployeeId } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
type EmailRoutingStorage = {
  userDataPath: string;
  emailRouting<T>(action: string, payload?: Record<string, unknown>): Promise<T>;
};

type Target = { threadId: string; toEmail: string; subject: string; references: string[] };
export type EmailRoute<T> = { sessionId: string; employeeId: string; target: T; pending: boolean; updatedAt: number };

/** SQL is canonical; legacy route metadata is imported once, with durable resumable checkpoints. */
export class EmailRoutingStore<T extends Target> {
  private writes: Promise<void> = Promise.resolve();
  private migration: Promise<void> | null = null;

  constructor(
    private readonly storage: EmailRoutingStorage,
    private readonly normalizeSubject: (subject: string | undefined) => string
  ) {}

  upsert(sessionId: string, employeeId: string, target: T, updatedAt = Date.now()): Promise<void> {
    this.writes = this.writes.catch(() => undefined).then(() => this.storage.emailRouting<void>('upsert', {
      sessionId, employeeId, target, subject: this.normalizeSubject(target.subject), updatedAt,
    }));
    return this.writes;
  }

  async find(action: 'thread' | 'reply', input: Record<string, unknown>): Promise<EmailRoute<T>[]> {
    await this.writes;
    if (!this.migration) {
      this.migration = this.importLegacy().catch(error => {
        this.migration = null;
        throw error;
      });
    }
    await this.migration;
    return this.storage.emailRouting<EmailRoute<T>[]>(action, input);
  }

  private async importLegacy(): Promise<void> {
    const progress = await this.storage.emailRouting<{ cursor: string; complete: number }>('cursor');
    if (progress.complete) return;
    const root = path.join(this.storage.userDataPath, 'agents');
    let agents: import('node:fs').Dirent[];
    try { agents = await fs.readdir(root, { withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      agents = [];
    }
    let cursor = progress.cursor;
    let visited = 0;
    let entries: Record<string, unknown>[] = [];
    for (const agent of agents.filter(entry => entry.isDirectory()).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const sessionsRoot = path.join(root, agent.name, 'sessions');
      let sessions: import('node:fs').Dirent[];
      try { sessions = await fs.readdir(sessionsRoot, { withFileTypes: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        continue;
      }
      for (const session of sessions.filter(entry => entry.isDirectory()).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        const next = agent.name + '/' + session.name;
        if (next <= progress.cursor) continue;
        const file = path.join(sessionsRoot, session.name, 'email-relay-target.json');
        try {
          const [raw, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
          const target = JSON.parse(raw) as T;
          if (target && typeof target === 'object' && !Array.isArray(target) &&
              typeof target.threadId === 'string' && target.threadId &&
              typeof target.toEmail === 'string' && target.toEmail) {
            entries.push({
              sessionId: session.name, employeeId: canonicalStoredEmployeeId(this.storage.userDataPath, agent.name),
              target: { ...target, references: Array.isArray(target.references) ? target.references : [] },
              subject: this.normalizeSubject(typeof target.subject === 'string' ? target.subject : ''), updatedAt: stat.mtimeMs,
            });
          }
        } catch (error) {
          // Missing/malformed legacy metadata is not a route. IO failures must remain retryable.
          if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        cursor = next;
        if (++visited % 128 === 0) {
          await this.storage.emailRouting('import', { entries, cursor });
          entries = [];
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
    }
    await this.storage.emailRouting('import', { entries, cursor, complete: true });
  }
}
