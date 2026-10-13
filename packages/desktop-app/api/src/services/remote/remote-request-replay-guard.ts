import { createHash } from 'node:crypto';
import { mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import * as path from 'node:path';

/** Exclusive files provide an atomic claim shared by generations and process restarts. */
export class RemoteRequestReplayGuard {
  private readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }
  async claim(sessionId: string, nonce: string, expiresAt: number): Promise<boolean> {
    const bucket = path.join(this.directory, String(Math.ceil(expiresAt / 60_000) * 60_000));
    await mkdir(bucket, { recursive: true, mode: 0o700 });
    const digest = createHash('sha256')
      .update(JSON.stringify([sessionId, nonce]))
      .digest('hex');
    try {
      await writeFile(path.join(bucket, digest), '', { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error; // Storage failure must never allow execution without a replay claim.
    }
  }
  async cleanup(now = Date.now()): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of entries.slice(0, 256)) {
      if (/^\d{13}$/.test(name) && Number(name) < now) {
        await rm(path.join(this.directory, name), { recursive: true, force: true });
      }
    }
  }
}
