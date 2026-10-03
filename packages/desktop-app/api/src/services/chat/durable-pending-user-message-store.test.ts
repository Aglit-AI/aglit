/// <reference types="jest" />
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DurablePendingUserMessageStore,
  attachRollbackCause,
  restoreClaimWithoutOverwrite,
} from './durable-pending-user-message-store';

const digestMessage = (message: string): string =>
  crypto.createHash('sha256').update(JSON.stringify(message)).digest('hex');

const sessionQueueDir = (root: string, sessionId: string): string =>
  path.join(root, crypto.createHash('sha256').update(sessionId).digest('hex'), 'queue');

const listQueue = (root: string, sessionId: string): string[] =>
  fs.readdirSync(sessionQueueDir(root, sessionId));

const queuedJsonPath = (root: string, sessionId: string): string => {
  const name = listQueue(root, sessionId).find(entry => entry.endsWith('.json'));
  if (!name) throw new Error('expected queued json');
  return path.join(sessionQueueDir(root, sessionId), name);
};

const writeQueuedMessage = (jsonPath: string, stored: Record<string, unknown>, message: string) => {
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({
      ...stored,
      message,
      messageDigest: digestMessage(message),
    }),
    'utf8'
  );
};

/** Deployed old recoverer: claim staleness is mtime only; filename stamps are ignored. */
const recoverLegacyMtimeClaims = (queueDir: string): void => {
  const now = Date.now();
  for (const name of fs.readdirSync(queueDir)) {
    if (!name.includes('.claim-')) continue;
    const claimPath = path.join(queueDir, name);
    if (now - fs.statSync(claimPath).mtimeMs < 60_000) continue;
    const originalPath = claimPath.slice(0, claimPath.indexOf('.claim-'));
    if (!fs.existsSync(originalPath)) fs.renameSync(claimPath, originalPath);
  }
};

describe('DurablePendingUserMessageStore claim freshness', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mailbox-claim-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('does not let a second store recover an aged queued entry after a fresh claim', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const other = new DurablePendingUserMessageStore(root);
    const sessionId = 'aged-queued-fresh-claim';
    expect(
      owner.queue(sessionId, {
        message: 'Keep me once',
        idempotencyKey: 'k1',
        queuedAt: Date.now(),
      })
    ).toBe(true);
    const jsonPath = queuedJsonPath(root, sessionId);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(jsonPath, aged, aged);

    expect(owner.consumePendingEntry(sessionId)?.message).toBe('Keep me once');
    expect(other.consumePendingEntry(sessionId)).toBeNull();
    expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
    expect(
      owner.queue(sessionId, {
        message: 'Keep me once',
        idempotencyKey: 'k1',
        queuedAt: Date.now(),
      })
    ).toBe(false);
  });

  it('treats a fresh 13-digit claim stamp as live even when mtime is old', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const other = new DurablePendingUserMessageStore(root);
    const sessionId = 'fresh-stamp-old-mtime';
    owner.queue(sessionId, {
      message: 'Keep ownership',
      idempotencyKey: 'k2',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const acquiredAt = Date.now();
    const claimPath = `${jsonPath}.claim-${acquiredAt}-999-${crypto.randomUUID()}`;
    fs.renameSync(jsonPath, claimPath);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(claimPath, aged, aged);

    expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
    expect(other.consumePendingEntry(sessionId)).toBeNull();
    expect(fs.existsSync(jsonPath)).toBe(false);
    expect(fs.existsSync(claimPath)).toBe(true);
    expect(fs.readFileSync(claimPath, 'utf8')).toContain('Keep ownership');
  });

  it('treats a vanished claim during read as contention without recreating it', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'vanished-claim';
    owner.queue(sessionId, {
      message: 'Do not recreate',
      idempotencyKey: 'k3',
      queuedAt: Date.now(),
    });
    const originalRead = fs.readFileSync.bind(fs);
    jest.spyOn(fs, 'readFileSync').mockImplementation(((file, encoding) => {
      if (String(file).includes('.claim-')) {
        try {
          fs.unlinkSync(String(file));
        } catch {
          // Already gone.
        }
        throw Object.assign(new Error('ENOENT: missing claim'), { code: 'ENOENT' });
      }
      return originalRead(file, encoding as BufferEncoding);
    }) as typeof fs.readFileSync);

    expect(owner.consumePendingEntry(sessionId)).toBeNull();
    expect(listQueue(root, sessionId).some(name => name.endsWith('.json'))).toBe(false);
    expect(owner.peekNativeUserEntries(sessionId)).toEqual([]);
  });

  it('still throws integrity errors and restores only onto a free original path', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'integrity-restore';
    owner.queue(sessionId, {
      message: 'Original bytes',
      idempotencyKey: 'k4',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const stored = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
      message: string;
      messageDigest: string;
    };
    fs.writeFileSync(
      jsonPath,
      JSON.stringify({ ...stored, messageDigest: 'not-the-digest' }),
      'utf8'
    );

    expect(() => owner.consumePendingEntry(sessionId)).toThrow(/integrity check failed/);
    expect(fs.existsSync(jsonPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(jsonPath, 'utf8')).message).toBe('Original bytes');
  });

  it('still throws EACCES without masking storage errors as contention', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'eacces-claim';
    owner.queue(sessionId, {
      message: 'Keep access errors',
      idempotencyKey: 'k5',
      queuedAt: Date.now(),
    });
    const originalRead = fs.readFileSync.bind(fs);
    const accessError = Object.assign(new Error('EACCES: claim'), { code: 'EACCES' });
    jest.spyOn(fs, 'readFileSync').mockImplementation(((file, encoding) => {
      if (String(file).includes('.claim-')) {
        throw accessError;
      }
      return originalRead(file, encoding as BufferEncoding);
    }) as typeof fs.readFileSync);

    let thrown: unknown;
    try {
      owner.consumePendingEntry(sessionId);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(accessError);
    const jsonPath = queuedJsonPath(root, sessionId);
    const bytes = originalRead(jsonPath, 'utf8');
    const staleClaim = `${jsonPath}.claim-${Date.now() - 120_000}-1-stale`;
    fs.renameSync(jsonPath, staleClaim);
    thrown = undefined;
    try {
      owner.peekNativeUserEntries(sessionId);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(accessError);
    expect(originalRead(jsonPath, 'utf8')).toBe(bytes);
  });

  it('closes the old-reader mtime steal window at rename before any later touch', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'old-reader-interleave';
    owner.queue(sessionId, {
      message: 'Held by owner',
      idempotencyKey: 'k7',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(jsonPath, aged, aged);
    const originalRename = fs.renameSync.bind(fs);
    jest.spyOn(fs, 'renameSync').mockImplementation(((from, to) => {
      originalRename(from, to);
      if (!String(to).includes('.claim-')) return;
      recoverLegacyMtimeClaims(path.dirname(String(to)));
    }) as typeof fs.renameSync);

    expect(owner.consumePendingEntry(sessionId)?.message).toBe('Held by owner');
    expect(fs.existsSync(jsonPath)).toBe(false);
    expect(listQueue(root, sessionId).some(name => name.endsWith('.json'))).toBe(false);
    expect(owner.peekNativeUserEntries(sessionId)).toEqual([]);
  });

  it('preserves utimes storage errors without claiming or overwriting the queue file', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'utimes-eacces';
    owner.queue(sessionId, {
      message: 'Stay queued',
      idempotencyKey: 'k8',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const originalUtimes = fs.utimesSync.bind(fs);
    jest.spyOn(fs, 'utimesSync').mockImplementation(((file, atime, mtime) => {
      if (String(file) === jsonPath) {
        throw Object.assign(new Error('EACCES: utimes'), { code: 'EACCES' });
      }
      return originalUtimes(file, atime, mtime);
    }) as typeof fs.utimesSync);

    expect(() => owner.consumePendingEntry(sessionId)).toThrow(/EACCES/);
    expect(JSON.parse(fs.readFileSync(jsonPath, 'utf8')).message).toBe('Stay queued');
  });

  it('does not overwrite another owner queued json when recovering a stale claim', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const sessionId = 'no-overwrite';
    owner.queue(sessionId, {
      message: 'First owner',
      idempotencyKey: 'k6',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const stored = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, unknown>;
    const staleAt = String(Date.now() - 120_000).padStart(13, '0');
    const claimPath = `${jsonPath}.claim-${staleAt}-1-${crypto.randomUUID()}`;
    fs.copyFileSync(jsonPath, claimPath);
    const otherMessage = 'Other owner kept this';
    writeQueuedMessage(jsonPath, stored, otherMessage);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(claimPath, aged, aged);

    expect(owner.peekNativeUserEntries(sessionId)[0]?.message).toBe(otherMessage);
    expect(fs.existsSync(claimPath)).toBe(false);
    const leftover = listQueue(root, sessionId).find(
      name =>
        name.includes('.claim-') &&
        fs
          .readFileSync(path.join(sessionQueueDir(root, sessionId), name), 'utf8')
          .includes('First owner')
    );
    expect(leftover).toBeDefined();
    expect(leftover).not.toContain('.excl-');
    const leftoverStamp = leftover!.match(/\.claim-(\d{13})-/)?.[1];
    expect(Number(leftoverStamp)).toBeGreaterThan(Number(staleAt));
    expect(JSON.parse(fs.readFileSync(jsonPath, 'utf8')).message).toBe(otherMessage);
  });

  it('does not clobber original when restore races with a recreated queue file', () => {
    const dir = fs.mkdtempSync(path.join(root, 'race-'));
    const originalPath = path.join(dir, 'entry.json');
    const claimPath = `${originalPath}.claim-0000000000001-1-deadbeef`;
    fs.writeFileSync(claimPath, 'claim-bytes', 'utf8');
    fs.writeFileSync(originalPath, 'other-owner-bytes', 'utf8');

    restoreClaimWithoutOverwrite(claimPath, originalPath);

    expect(fs.readFileSync(originalPath, 'utf8')).toBe('other-owner-bytes');
    expect(fs.existsSync(claimPath)).toBe(false);
    const leftover = fs
      .readdirSync(dir)
      .find(name => name.includes('.claim-') && name !== path.basename(claimPath));
    expect(leftover).toBeDefined();
    expect(leftover).not.toContain('.excl-');
    expect(fs.readFileSync(path.join(dir, leftover!), 'utf8')).toBe('claim-bytes');
    const leftoverStamp = leftover!.match(/\.claim-(\d{13})-/)?.[1];
    expect(Number(leftoverStamp)).toBeGreaterThan(1);
  });

  it('preserves the integrity error when rollback also fails', () => {
    const integrity = Object.assign(new Error('Pending user input integrity check failed'), {
      code: 'EIO',
      errno: -5,
    });
    const rollbackFailure = Object.assign(new Error('EACCES: rollback'), { code: 'EACCES' });
    const thrown = attachRollbackCause(integrity, rollbackFailure);
    expect(thrown).toBe(integrity);
    expect(thrown).toMatchObject({ code: 'EIO', errno: -5 });
    expect(thrown.message).toMatch(/integrity check failed/);
    const rollback =
      (thrown as Error & { rollbackError?: NodeJS.ErrnoException }).rollbackError ?? thrown.cause;
    expect(rollback).toMatchObject({ code: 'EACCES' });
    expect(String(rollback)).toMatch(/rollback/);
  });

  it('restores onto a free original path without using POSIX rename overwrite', () => {
    const dir = fs.mkdtempSync(path.join(root, 'restore-'));
    const originalPath = path.join(dir, 'entry.json');
    const claimPath = `${originalPath}.claim-0000000000001-1-deadbeef`;
    fs.writeFileSync(claimPath, 'claim-bytes', 'utf8');
    const copySpy = jest.spyOn(fs, 'copyFileSync');
    const linkSpy = jest.spyOn(fs, 'linkSync');
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = jest.spyOn(fs, 'renameSync').mockImplementation(((from, to) => {
      if (path.resolve(String(to)) === path.resolve(originalPath)) {
        throw new Error('must not rename onto dest');
      }
      return originalRename(from, to);
    }) as typeof fs.renameSync);

    restoreClaimWithoutOverwrite(claimPath, originalPath);

    expect(copySpy).not.toHaveBeenCalled();
    expect(linkSpy).toHaveBeenCalled();
    expect(renameSpy).not.toHaveBeenCalledWith(expect.anything(), originalPath);
    expect(fs.readFileSync(originalPath, 'utf8')).toBe('claim-bytes');
    expect(fs.existsSync(claimPath)).toBe(false);
    expect(fs.statSync(originalPath).nlink).toBe(1);
  });

  it('publishes complete bytes atomically and never leaves a partial dest', () => {
    const dir = fs.mkdtempSync(path.join(root, 'atomic-'));
    const originalPath = path.join(dir, 'entry.json');
    const claimPath = `${originalPath}.claim-0000000000001-1-deadbeef`;
    const complete = '{"message":"complete-bytes-from-claim"}';
    fs.writeFileSync(claimPath, complete, 'utf8');
    const observed: string[] = [];
    const originalLink = fs.linkSync.bind(fs);
    jest.spyOn(fs, 'linkSync').mockImplementation(((from, to) => {
      originalLink(from, to);
      observed.push(fs.readFileSync(String(to), 'utf8'));
    }) as typeof fs.linkSync);

    restoreClaimWithoutOverwrite(claimPath, originalPath);

    expect(observed).toEqual([complete]);
    expect(fs.readFileSync(originalPath, 'utf8')).toBe(complete);
  });

  it('lets only one recoverer own a stale claim before publication', () => {
    const dir = fs.mkdtempSync(path.join(root, 'exclusive-'));
    const originalPath = path.join(dir, 'entry.json');
    const claimPath = `${originalPath}.claim-0000000000001-1-deadbeef`;
    fs.writeFileSync(claimPath, 'claim-bytes', 'utf8');
    const originalRename = fs.renameSync.bind(fs);
    let nested = false;
    jest.spyOn(fs, 'renameSync').mockImplementation(((from, to) => {
      originalRename(from, to);
      if (!nested && String(from) === claimPath) {
        nested = true;
        restoreClaimWithoutOverwrite(claimPath, originalPath);
      }
    }) as typeof fs.renameSync);

    restoreClaimWithoutOverwrite(claimPath, originalPath);

    expect(fs.readFileSync(originalPath, 'utf8')).toBe('claim-bytes');
    expect(fs.existsSync(claimPath)).toBe(false);
    expect(fs.readdirSync(dir).filter(name => name.includes('.claim-'))).toEqual([]);
  });

  it('does not republish after a consumer takes dest while exclusive unlink is pending', () => {
    const dir = fs.mkdtempSync(path.join(root, 'interleave-'));
    const originalPath = path.join(dir, 'entry.json');
    const claimPath = `${originalPath}.claim-0000000000001-1-deadbeef`;
    fs.writeFileSync(claimPath, 'claim-bytes', 'utf8');
    const originalLink = fs.linkSync.bind(fs);
    jest.spyOn(fs, 'linkSync').mockImplementation(((from, to) => {
      originalLink(from, to);
      const consumeClaim = `${String(to)}.claim-consumer`;
      fs.renameSync(String(to), consumeClaim);
      fs.unlinkSync(consumeClaim);
    }) as typeof fs.linkSync);

    restoreClaimWithoutOverwrite(claimPath, originalPath);

    expect(fs.existsSync(originalPath)).toBe(false);
    expect(fs.existsSync(claimPath)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('keeps exclusive ownership when a full reader and legacy mtime recoverer interleave after exclusive rename', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const other = new DurablePendingUserMessageStore(root);
    const sessionId = 'full-reader-interleave';
    expect(
      owner.queue(sessionId, {
        message: 'Once only',
        idempotencyKey: 'k-full-scan',
        queuedAt: Date.now(),
      })
    ).toBe(true);
    const jsonPath = queuedJsonPath(root, sessionId);
    const staleAt = String(Date.now() - 120_000).padStart(13, '0');
    const claimPath = `${jsonPath}.claim-${staleAt}-1-${crypto.randomUUID()}`;
    fs.renameSync(jsonPath, claimPath);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(claimPath, aged, aged);
    const queueDir = sessionQueueDir(root, sessionId);
    const originalRename = fs.renameSync.bind(fs);
    let interleaved = false;
    jest.spyOn(fs, 'renameSync').mockImplementation(((from, to) => {
      originalRename(from, to);
      if (interleaved || String(from) !== claimPath) return;
      interleaved = true;
      expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
      expect(other.consumePendingEntry(sessionId)).toBeNull();
      recoverLegacyMtimeClaims(queueDir);
    }) as typeof fs.renameSync);

    expect(owner.consumePendingEntry(sessionId)?.message).toBe('Once only');
    expect(other.consumePendingEntry(sessionId)).toBeNull();
    expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
    expect(listQueue(root, sessionId).some(name => name.endsWith('.json'))).toBe(false);
    expect(interleaved).toBe(true);
  });

  it('recovers without duplicate after crash between link and unlink through a full scan', () => {
    const owner = new DurablePendingUserMessageStore(root);
    const other = new DurablePendingUserMessageStore(root);
    const sessionId = 'crash-after-link';
    owner.queue(sessionId, {
      message: 'No duplicate',
      idempotencyKey: 'k-crash-link',
      queuedAt: Date.now(),
    });
    const jsonPath = queuedJsonPath(root, sessionId);
    const staleAt = String(Date.now() - 120_000).padStart(13, '0');
    const claimPath = `${jsonPath}.claim-${staleAt}-1-${crypto.randomUUID()}`;
    fs.renameSync(jsonPath, claimPath);
    const aged = Date.now() / 1000 - 120;
    fs.utimesSync(claimPath, aged, aged);
    const originalUnlink = fs.unlinkSync.bind(fs);
    jest.spyOn(fs, 'unlinkSync').mockImplementation((file => {
      if (String(file).includes('.claim-') && fs.existsSync(jsonPath)) {
        try {
          if (fs.statSync(jsonPath).nlink > 1) {
            throw Object.assign(new Error('simulated crash after link'), { code: 'EIO' });
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EIO') throw error;
        }
      }
      return originalUnlink(file);
    }) as typeof fs.unlinkSync);

    expect(() => owner.peekNativeUserEntries(sessionId)).toThrow(/simulated crash after link/);
    jest.restoreAllMocks();

    expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
    recoverLegacyMtimeClaims(sessionQueueDir(root, sessionId));
    const queueDir = sessionQueueDir(root, sessionId);
    const jsonName = fs.readdirSync(queueDir).find(name => name.endsWith('.json'));
    expect(jsonName).toBeDefined();
    const published = path.join(queueDir, jsonName!);
    expect(fs.statSync(published).nlink).toBeGreaterThan(1);
    const oldReaderClaim = `${published}.claim-oldreader`;
    fs.renameSync(published, oldReaderClaim);
    expect(JSON.parse(fs.readFileSync(oldReaderClaim, 'utf8')).message).toBe('No duplicate');
    fs.unlinkSync(oldReaderClaim);
    const deliveredMarker = path.join(
      root,
      crypto.createHash('sha256').update(sessionId).digest('hex'),
      'delivered',
      crypto.createHash('sha256').update('k-crash-link').digest('hex') + '.json'
    );
    fs.mkdirSync(path.dirname(deliveredMarker), { recursive: true });
    fs.writeFileSync(
      deliveredMarker,
      JSON.stringify({ expiresAt: Date.now() + 10 * 60_000 }),
      'utf8'
    );
    expect(
      owner.queue(sessionId, {
        message: 'Keep unacked',
        idempotencyKey: 'k-unacked',
        queuedAt: Date.now(),
      })
    ).toBe(true);
    expect(fs.readdirSync(queueDir).some(name => name.includes('.claim-'))).toBe(true);
    const later = Date.now() + 61_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    expect(other.peekNativeUserEntries(sessionId).map(entry => entry.message)).toEqual([
      'Keep unacked',
    ]);
    expect(other.consumePendingEntry(sessionId)?.message).toBe('Keep unacked');
    expect(other.consumePendingEntry(sessionId)).toBeNull();
    expect(other.peekNativeUserEntries(sessionId)).toEqual([]);
    expect(listQueue(root, sessionId).some(name => name.endsWith('.json'))).toBe(false);
    expect(
      listQueue(root, sessionId).some(
        name =>
          name.includes('.claim-') &&
          fs.readFileSync(path.join(queueDir, name), 'utf8').includes('No duplicate')
      )
    ).toBe(false);
  });
});
