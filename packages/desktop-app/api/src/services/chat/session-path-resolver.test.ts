/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  clearSessionPathResolverCache,
  getCanonicalSessionPath,
  readSessionAgentIdFromPath,
  resolveSessionPath,
} from './session-path-resolver';

describe('session-path-resolver', () => {
  let tmpRoot: string;

  beforeEach(() => {
    clearSessionPathResolverCache();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-path-resolver-'));
  });

  it('returns the same canonical path for repeated missing-session lookups', () => {
    const storageManager = createStorageManager();
    fs.mkdirSync(path.join(tmpRoot, 'agents', 'agent-one', 'sessions'), { recursive: true });

    const first = resolveSessionPath(storageManager, { sessionId: 'missing-session' });
    const second = resolveSessionPath(storageManager, { sessionId: 'missing-session' });

    expect(first).toBe(path.join(tmpRoot, 'sessions', 'missing-session'));
    expect(second).toBe(first);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const createStorageManager = () =>
    ({
      userDataPath: tmpRoot,
      getFullFilePath(parts: string[]) {
        return path.join(tmpRoot, ...parts);
      },
    }) as any;

  it('reuses the known owner for compatibility writes instead of creating a global shell', () => {
    const owned = path.join(tmpRoot, 'agents', 'manager', 'sessions', 'write-session');
    fs.mkdirSync(owned, { recursive: true });
    fs.writeFileSync(
      path.join(owned, 'session-config.json'),
      JSON.stringify({ agentId: 'manager' })
    );
    expect(
      getCanonicalSessionPath(createStorageManager(), 'write-session', { ensureDirectory: true })
    ).toBe(owned);
    expect(fs.existsSync(path.join(tmpRoot, 'sessions', 'write-session'))).toBe(false);
  });

  it('rejects ambiguous owner discovery before a compatibility write', () => {
    for (const agentId of ['one', 'two']) {
      const owned = path.join(tmpRoot, 'agents', agentId, 'sessions', 'ambiguous-write');
      fs.mkdirSync(owned, { recursive: true });
      fs.writeFileSync(path.join(owned, 'session-config.json'), JSON.stringify({ agentId }));
    }
    expect(() =>
      getCanonicalSessionPath(createStorageManager(), 'ambiguous-write', { ensureDirectory: true })
    ).toThrow('Ambiguous session ownership');
    expect(fs.existsSync(path.join(tmpRoot, 'sessions', 'ambiguous-write'))).toBe(false);
  });

  it('keeps unambiguous legacy sessions while explicit writes never fall into another agent', () => {
    const legacy = path.join(tmpRoot, 'sessions', 'legacy-write');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'session-config.json'), '{}');
    expect(
      getCanonicalSessionPath(createStorageManager(), 'legacy-write', { ensureDirectory: true })
    ).toBe(legacy);
    const other = path.join(tmpRoot, 'agents', 'other', 'sessions', 'owned-write');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'session-config.json'), JSON.stringify({ agentId: 'other' }));
    const requested = getCanonicalSessionPath(createStorageManager(), 'owned-write', {
      agentId: 'requested',
      ensureDirectory: true,
    });
    expect(requested).toBe(path.join(tmpRoot, 'agents', 'requested', 'sessions', 'owned-write'));
    expect(requested).not.toBe(other);
  });

  it('rejects conflicting persisted ownership in an explicit agent directory', () => {
    const owned = path.join(tmpRoot, 'agents', 'manager', 'sessions', 'conflict');
    fs.mkdirSync(owned, { recursive: true });
    fs.writeFileSync(path.join(owned, 'session-config.json'), JSON.stringify({ agentId: 'other' }));
    expect(() =>
      resolveSessionPath(createStorageManager(), {
        agentId: 'manager',
        sessionId: 'conflict',
        ensureDirectory: true,
      })
    ).toThrow('Session ownership conflicts');
  });

  it('reads an explicitly owned packaged session from the macOS dev sibling root', () => {
    const appSupportRoot = path.join(tmpRoot, 'Application Support');
    const devRoot = path.join(appSupportRoot, 'Aglit AI (Dev)');
    const packagedRoot = path.join(appSupportRoot, 'Aglit AI');
    const agentId = 'aglit-agle-agent';
    const sessionId = 'packaged-session-visible-in-dev';
    const packagedSessionPath = path.join(packagedRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(packagedSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(packagedSessionPath, 'session-config.json'),
      JSON.stringify({ agentId }),
      'utf-8'
    );

    const storageManager = {
      userDataPath: devRoot,
      getFullFilePath(parts: string[]) {
        return path.join(devRoot, ...parts);
      },
    } as any;

    expect(resolveSessionPath(storageManager, { agentId, sessionId })).toBe(packagedSessionPath);
  });

  it('rejects a packaged dev-sibling session owned by another agent', () => {
    const appSupportRoot = path.join(tmpRoot, 'Application Support');
    const devRoot = path.join(appSupportRoot, 'Aglit AI (Dev)');
    const packagedRoot = path.join(appSupportRoot, 'Aglit AI');
    const sessionId = 'packaged-session-wrong-owner';
    const candidate = path.join(packagedRoot, 'agents', 'agent-one', 'sessions', sessionId);
    fs.mkdirSync(candidate, { recursive: true });
    fs.writeFileSync(
      path.join(candidate, 'session-config.json'),
      JSON.stringify({ agentId: 'agent-two' }),
      'utf-8'
    );

    const storageManager = {
      userDataPath: devRoot,
      getFullFilePath(parts: string[]) {
        return path.join(devRoot, ...parts);
      },
    } as any;

    expect(resolveSessionPath(storageManager, { agentId: 'agent-one', sessionId })).toBe(
      path.join(devRoot, 'agents', 'agent-one', 'sessions', sessionId)
    );
  });

  it('does not scan leftover agent archives when resolving a session without agent id', () => {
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

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(
      path.join(tmpRoot, 'sessions', sessionId)
    );
    expect(resolveSessionPath(storageManager, { agentId: 'aglit-agle-agent', sessionId })).toBe(
      legacySessionPath
    );
    expect(readSessionAgentIdFromPath(legacySessionPath)).toBe('aglit-agle-agent');
  });

  it('rescans past an empty canonical shell when agent-scoped history appears', () => {
    const storageManager = createStorageManager();
    const sessionId = 'empty-canonical-shell';
    const canonicalSessionPath = path.join(tmpRoot, 'sessions', sessionId);
    const agentSessionPath = path.join(
      tmpRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId
    );
    fs.mkdirSync(path.join(canonicalSessionPath, 'live-streams'), { recursive: true });
    fs.writeFileSync(
      path.join(canonicalSessionPath, 'live-streams', 'state.json'),
      JSON.stringify({ active: false }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(canonicalSessionPath);

    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(agentSessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'aglit-agle-agent' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(agentSessionPath);
    expect(resolveSessionPath(storageManager, { agentId: 'aglit-agle-agent', sessionId })).toBe(
      agentSessionPath
    );
  });

  it('prefers the owned transcript over an ownerless global session shell', () => {
    const storageManager = createStorageManager();
    const sessionId = 'owned-transcript-with-global-assets';
    const globalSessionPath = path.join(tmpRoot, 'sessions', sessionId);
    const agentSessionPath = path.join(tmpRoot, 'agents', 'agent-one', 'sessions', sessionId);
    fs.mkdirSync(globalSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(globalSessionPath, 'session-config.json'),
      JSON.stringify({ deviceId: 'device-one' }),
      'utf-8'
    );
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(agentSessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'agent-one' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(agentSessionPath);
    expect(resolveSessionPath(storageManager, { sessionId })).toBe(agentSessionPath);
  });

  it('keeps agent-scoped storage canonical when a matching legacy global session exists', () => {
    const storageManager = createStorageManager();
    const sessionId = 'split-session';
    const agentSessionPath = path.join(tmpRoot, 'agents', 'agent-one', 'sessions', sessionId);
    const globalSessionPath = path.join(tmpRoot, 'sessions', sessionId);
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(globalSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(globalSessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'agent-one' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { agentId: 'agent-one', sessionId })).toBe(
      agentSessionPath
    );
    expect(resolveSessionPath(storageManager, { sessionId })).toBe(globalSessionPath);
  });

  it('does not cross an explicit agent boundary for a differently owned global session', () => {
    const storageManager = createStorageManager();
    const sessionId = 'owned-by-another-agent';
    const agentSessionPath = path.join(tmpRoot, 'agents', 'agent-one', 'sessions', sessionId);
    const globalSessionPath = path.join(tmpRoot, 'sessions', sessionId);
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(globalSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(globalSessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'agent-two' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { agentId: 'agent-one', sessionId })).toBe(
      agentSessionPath
    );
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
