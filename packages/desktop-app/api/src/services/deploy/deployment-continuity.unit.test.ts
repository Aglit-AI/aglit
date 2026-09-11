import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { PathManager } from '../../utils/path-manager';
import { readProviderTaskLinkage } from './deployment-continuity';

describe('readProviderTaskLinkage', () => {
  let userData: string;
  let userDataSpy: jest.SpyInstance;

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-drain-linkage-'));
    userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
  });

  afterEach(() => {
    userDataSpy.mockRestore();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  it('marks missing provider scope as unknown', async () => {
    await expect(readProviderTaskLinkage({ sessionId: 'session' })).resolves.toEqual({
      agentId: null,
      sessionId: 'session',
      status: 'unknown',
      reason: 'provider_scope_missing',
    });
  });

  it.each(['missing', 'invalid'])('marks %s session config as unknown', async kind => {
    if (kind === 'invalid') {
      const directory = path.join(userData, 'agents', 'agent', 'sessions', 'session');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'session-config.json'), '{');
    }
    await expect(
      readProviderTaskLinkage({ agentId: 'agent', sessionId: 'session' })
    ).resolves.toEqual({
      agentId: 'agent',
      sessionId: 'session',
      status: 'unknown',
      reason: 'session_config_unavailable',
    });
  });

  it('distinguishes a readable session that is not task-linked', async () => {
    const directory = path.join(userData, 'agents', 'agent', 'sessions', 'session');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'session-config.json'), '{}');

    await expect(
      readProviderTaskLinkage({ agentId: 'agent', sessionId: 'session' })
    ).resolves.toEqual({ agentId: 'agent', sessionId: 'session', status: 'unlinked' });
  });
});
