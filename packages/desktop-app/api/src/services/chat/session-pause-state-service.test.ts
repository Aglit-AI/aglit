import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import {
  clearSessionPausedByUser,
  isSessionPersistentlyPausedByUser,
  persistSessionPausedByUser,
} from './session-pause-state-service';

describe('session pause state', () => {
  let userDataPath: string;

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-pause-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('clears both agent-scoped and legacy global pause state', async () => {
    const sessionId = 'session-durable';
    const agentId = 'agent-durable';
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

    await expect(clearSessionPausedByUser(sessionId, agentId)).resolves.toBe(true);

    for (const configPath of configPaths) {
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
        pausedByUser: false,
        pauseReason: null,
        pausedAt: null,
      });
    }
    expect(isSessionPersistentlyPausedByUser(sessionId, agentId)).toBe(false);
  });

  it('keeps all existing config copies synchronized when the user stops a session', async () => {
    const sessionId = 'session-stop';
    const agentId = 'agent-stop';
    const configPaths = [
      path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, 'session-config.json'),
      path.join(userDataPath, 'sessions', sessionId, 'session-config.json'),
    ];
    for (const configPath of configPaths) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify({ pausedByUser: false }));
    }

    await expect(persistSessionPausedByUser(sessionId, agentId)).resolves.toBe(true);

    for (const configPath of configPaths) {
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
        pausedByUser: true,
        pauseReason: 'user_stop',
      });
    }
    expect(isSessionPersistentlyPausedByUser(sessionId, agentId)).toBe(true);
  });
});
