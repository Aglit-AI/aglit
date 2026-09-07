/// <reference types="jest" />
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { countLiveProviderSessionsOwnedByGeneration } from './runtime-generation-supervisor';

describe('native provider generation drain', () => {
  let registry: string;
  const priorRegistry = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
  beforeEach(() => {
    registry = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-drain-'));
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = registry;
  });
  afterEach(() => {
    if (priorRegistry === undefined) delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    else process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = priorRegistry;
    fs.rmSync(registry, { recursive: true, force: true });
  });
  it.each(['active', 'paused', 'completed'])(
    'retains the owner while its native PID lives (%s)',
    status => {
      fs.writeFileSync(
        path.join(registry, 'session.json'),
        JSON.stringify({
          sessionId: 'session',
          streamId: 'stream',
          ownerProcessPid: 1234,
          pid: process.pid,
          status,
        })
      );
      expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(1);
      expect(countLiveProviderSessionsOwnedByGeneration({ pid: 5678 })).toBe(0);
    }
  );
  it('releases the owner after its native process exits or record is removed', () => {
    fs.writeFileSync(
      path.join(registry, 'session.json'),
      JSON.stringify({
        sessionId: 'session',
        ownerProcessPid: 1234,
        pid: 2147483647,
        status: 'active',
      })
    );
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
    fs.unlinkSync(path.join(registry, 'session.json'));
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
  });
  it('does not mistake an unreadable registry for a drained generation', () => {
    const invalidDirectory = path.join(registry, 'not-a-directory');
    fs.writeFileSync(invalidDirectory, '');
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = invalidDirectory;
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBeGreaterThan(0);
  });
});
