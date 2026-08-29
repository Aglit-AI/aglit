import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import { writeSessionConfigFile } from './session-config-utils';

const getSessionConfigPaths = (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): string[] => {
  const paths = new Set<string>();
  if (explicitSessionPath) paths.add(path.join(explicitSessionPath, 'session-config.json'));
  if (agentId) {
    paths.add(
      path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        'session-config.json'
      )
    );
  }
  paths.add(path.join(PathManager.getUserDataPath(), 'sessions', sessionId, 'session-config.json'));
  return [...paths];
};

export const persistSessionPausedByUser = async (
  sessionId: string,
  agentId?: string | null
): Promise<boolean> => {
  let updated = false;
  for (const configPath of getSessionConfigPaths(sessionId, agentId)) {
    try {
      const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as Record<
        string,
        unknown
      >;
      await writeSessionConfigFile(configPath, {
        ...parsed,
        pausedByUser: true,
        pauseReason: 'user_stop',
        pausedAt: Date.now(),
        updatedAt: new Date().toISOString(),
      });
      updated = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[SessionPauseState] Failed to persist stop state ${configPath}:`, error);
      }
    }
  }
  return updated;
};

export const clearSessionPausedByUser = async (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): Promise<boolean> => {
  let updated = false;
  for (const configPath of getSessionConfigPaths(sessionId, agentId, explicitSessionPath)) {
    try {
      const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as Record<
        string,
        unknown
      >;
      await writeSessionConfigFile(configPath, {
        ...parsed,
        pausedByUser: false,
        pauseReason: null,
        pausedAt: null,
        updatedAt: new Date().toISOString(),
      });
      updated = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[SessionPauseState] Failed to clear stop state ${configPath}:`, error);
      }
    }
  }
  return updated;
};

export const isSessionPersistentlyPausedByUser = (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): boolean => {
  // Session IDs can still have a legacy global compatibility copy in addition to the
  // agent-scoped source of truth. Read the first existing config in canonical precedence order;
  // combining booleans across copies lets an old global `true` override a newer agent-scoped
  // `false` forever and makes an active task look user-cancelled.
  for (const configPath of getSessionConfigPaths(sessionId, agentId, explicitSessionPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
      return config.pausedByUser === true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[SessionPauseState] Failed to read stop state ${configPath}:`, error);
      }
    }
  }
  return false;
};
