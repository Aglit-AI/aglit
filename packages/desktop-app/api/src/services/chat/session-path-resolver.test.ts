/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  clearSessionPathResolverCache,
  readSessionAgentIdFromPath,
  resolveSessionPath,
} from './session-path-resolver';

describe('session-path-resolver', () => {
  let tmpRoot: string;

  beforeEach(() => {
    clearSessionPathResolverCache();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-path-resolver-'));
  });

  it('negative-caches missing legacy lookups instead of rescanning every agent on retries', () => {
    const storageManager = createStorageManager();
    fs.mkdirSync(path.join(tmpRoot, 'agents', 'agent-one', 'sessions'), { recursive: true });
    const readdirSpy = jest.spyOn(fs, 'readdirSync');

    const first = resolveSessionPath(storageManager, { sessionId: 'missing-session' });
    const second = resolveSessionPath(storageManager, { sessionId: 'missing-session' });

    expect(first).toBe(path.join(tmpRoot, 'sessions', 'missing-session'));
    expect(second).toBe(first);
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    readdirSpy.mockRestore();
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const createStorageManager = () =>
    ({
      getFullFilePath(parts: string[]) {
        return path.join(tmpRoot, ...parts);
      },
    }) as any;

  it('falls back to legacy agent-scoped sessions and infers agent id from the path', () => {
    const storageManager = createStorageManager();
    const sessionId = 'legacy-session';
    const legacySessionPath = path.join(
      tmpRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId
    );
    fs.mkdirSync(legacySessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(legacySessionPath, 'session-config.json'),
      JSON.stringify({ createdAt: '2026-06-15T07:44:35.683Z' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(legacySessionPath);
    expect(readSessionAgentIdFromPath(legacySessionPath)).toBe('aglit-agle-agent');
  });

  it('uses the owning agent path when both agent-scoped and global trees exist', () => {
    const storageManager = createStorageManager();
    const sessionId = 'split-session';
    const agentSessionPath = path.join(tmpRoot, 'agents', 'agent-one', 'sessions', sessionId);
    const globalSessionPath = path.join(tmpRoot, 'sessions', sessionId);
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(globalSessionPath, { recursive: true });

    expect(resolveSessionPath(storageManager, { agentId: 'agent-one', sessionId })).toBe(
      agentSessionPath
    );
    expect(resolveSessionPath(storageManager, { sessionId })).toBe(globalSessionPath);
  });

  it('creates a new owned session directly without scanning unrelated agents', () => {
    const storageManager = createStorageManager();
    const sessionId = 'new-owned-session';
    fs.mkdirSync(path.join(tmpRoot, 'agents', 'unrelated', 'sessions'), { recursive: true });

    const resolved = resolveSessionPath(storageManager, {
      agentId: 'agent-one',
      sessionId,
      ensureDirectory: true,
    });

    expect(resolved).toBe(path.join(tmpRoot, 'agents', 'agent-one', 'sessions', sessionId));
    expect(fs.statSync(resolved).isDirectory()).toBe(true);
  });
});
