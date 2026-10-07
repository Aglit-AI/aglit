import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import {
  clearSessionTerminalState,
  clearCompletedSessionTerminalState,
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

  it.each(['completed', 'stopped', 'cancelled'] as const)(
    'queued continuation resets only a completed turn, preserving %s ordering',
    async reason => {
      const sessionId = 'queued-follow-up';
      const agentId = 'agent';
      const configPath = path.join(
        userDataPath,
        'agents',
        agentId,
        'sessions',
        sessionId,
        'session-config.json'
      );
      const stopAudit = [{ timestamp: new Date(100).toISOString() }];
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        JSON.stringify({ terminalReason: reason, terminalAt: 123, stopAudit, taskId: 'task' })
      );
      await clearCompletedSessionTerminalState(sessionId, agentId);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
        terminalReason: reason === 'completed' ? null : reason,
        terminalAt: reason === 'completed' ? null : 123,
        stopAudit,
        taskId: 'task',
      });
    }
  );

  it('checks the latest terminal marker inside the write queue before a queued reset', async () => {
    const sessionId = 'queued-stop-race';
    const agentId = 'agent';
    const configPath = path.join(
      userDataPath,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ terminalReason: 'completed' }));
    const { patchSessionConfigFile } = await import('./session-config-utils');
    const stop = patchSessionConfigFile(configPath, () => ({
      terminalReason: 'stopped',
      terminalAt: 456,
    }));
    const reset = clearCompletedSessionTerminalState(sessionId, agentId);
    await Promise.all([stop, reset]);
    expect(readSessionTerminalReason(sessionId, agentId)).toBe('stopped');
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

  it('persists a bounded stop audit with target, task, origin, and explicit action', async () => {
    const sessionId = 'session-stop-audit';
    const agentId = 'agent-stop-audit';
    const configPath = path.join(
      userDataPath,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ taskId: 'task-bound-to-session' }));

    for (let index = 0; index < 25; index += 1) {
      await persistSessionTerminalState(sessionId, 'stopped', {
        agentId,
        stopAudit: {
          timestamp: new Date(1_788_000_000_000 + index).toISOString(),
          routeToolOrigin: 'chat_stop_route',
          requestedTarget: { sessionId, agentId },
          explicitUserActionSource: 'stop_button',
        },
      });
    }

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.stopAudit).toHaveLength(20);
    expect(config.stopAudit[0]).toMatchObject({
      timestamp: new Date(1_788_000_000_005).toISOString(),
      routeToolOrigin: 'chat_stop_route',
      requestedTarget: { sessionId, agentId },
      taskBinding: { taskId: 'task-bound-to-session' },
      explicitUserActionSource: 'stop_button',
    });
    expect(config.stopAudit[19].timestamp).toBe(new Date(1_788_000_000_024).toISOString());
  });
});
