import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import {
  clearSessionTerminalState,
  isSessionPersistentlyTerminal,
  persistSessionTerminalState,
  readSessionTerminalReason,
} from './session-lifecycle-state-service';

describe('session lifecycle state', () => {
  let userDataPath: string;

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-lifecycle-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('persists one terminal state with a typed reason and removes legacy pause fields', async () => {
    const sessionId = 'session-terminal';
    const agentId = 'agent-terminal';
    const configPaths = [
      path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, 'session-config.json'),
      path.join(userDataPath, 'sessions', sessionId, 'session-config.json'),
    ];
    for (const configPath of configPaths) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        JSON.stringify({ pausedByUser: true, pauseReason: 'user_stop', pausedAt: 123 })
      );
    }

    await expect(persistSessionTerminalState(sessionId, 'completed', { agentId })).resolves.toBe(
      true
    );

    for (const configPath of configPaths) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config).toMatchObject({
        terminalReason: 'completed',
      });
      expect(config).not.toHaveProperty('pausedByUser');
      expect(config).not.toHaveProperty('pauseReason');
      expect(config).not.toHaveProperty('pausedAt');
    }
    expect(readSessionTerminalReason(sessionId, agentId)).toBe('completed');
    expect(isSessionPersistentlyTerminal(sessionId, agentId)).toBe(true);
  });

  it('requires an explicit continuation to return a terminal session to active', async () => {
    const sessionId = 'session-continue';
    const agentId = 'agent-continue';
    const configPath = path.join(
      userDataPath,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ terminalReason: 'stopped', terminalAt: 123 }));

    await expect(clearSessionTerminalState(sessionId, agentId)).resolves.toBe(true);

    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
      terminalReason: null,
      terminalAt: null,
    });
    expect(isSessionPersistentlyTerminal(sessionId, agentId)).toBe(false);
  });

  it('keeps repeated terminal writes byte-for-byte inert', async () => {
    const sessionId = 'session-terminal-idempotent';
    const agentId = 'agent-terminal-idempotent';
    const configPath = path.join(
      userDataPath,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        createdAt: '2026-08-29T12:00:00.000Z',
        updatedAt: '2026-08-29T12:05:00.000Z',
        terminalReason: 'completed',
        terminalAt: 1788024300000,
      })
    );
    const before = fs.readFileSync(configPath, 'utf8');

    await expect(persistSessionTerminalState(sessionId, 'completed', { agentId })).resolves.toBe(
      false
    );
    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
  });

  it('uses the agent-scoped source of truth when a stale global copy disagrees', () => {
    const sessionId = 'session-split-brain';
    const agentId = 'agent-split-brain';
    const agentConfigPath = path.join(
      userDataPath,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    const globalConfigPath = path.join(userDataPath, 'sessions', sessionId, 'session-config.json');
    fs.mkdirSync(path.dirname(agentConfigPath), { recursive: true });
    fs.mkdirSync(path.dirname(globalConfigPath), { recursive: true });
    fs.writeFileSync(agentConfigPath, JSON.stringify({ terminalReason: null }));
    fs.writeFileSync(
      globalConfigPath,
      JSON.stringify({ terminalReason: 'stopped', terminalAt: 123 })
    );

    expect(readSessionTerminalReason(sessionId, agentId)).toBeNull();
  });
});
