import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';
import { writeSessionConfigFile } from './session-config-utils';

export type SessionTerminalReason = 'completed' | 'stopped' | 'cancelled';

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

const updateSessionTerminalState = async (
  sessionId: string,
  options: {
    agentId?: string | null;
    explicitSessionPath?: string | null;
    reason?: SessionTerminalReason | null;
  } = {}
): Promise<boolean> => {
  let updated = false;
  for (const configPath of getSessionConfigPaths(
    sessionId,
    options.agentId,
    options.explicitSessionPath
  )) {
    try {
      const parsed = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as Record<
        string,
        unknown
      >;
      const {
        pausedByUser: _legacyPausedByUser,
        pauseReason: _legacyPauseReason,
        pausedAt: _legacyPausedAt,
        ...withoutLegacyPause
      } = parsed;
      const nextReason = options.reason ?? null;
      const hasLegacyPauseState =
        'pausedByUser' in parsed || 'pauseReason' in parsed || 'pausedAt' in parsed;
      if (parsed.terminalReason === nextReason && !hasLegacyPauseState) {
        continue;
      }
      await writeSessionConfigFile(configPath, {
        ...withoutLegacyPause,
        terminalReason: nextReason,
        terminalAt: nextReason ? Date.now() : null,
        updatedAt: new Date().toISOString(),
      });
      updated = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[SessionLifecycleState] Failed to persist terminal state ${configPath}:`,
          error
        );
      }
    }
  }
  return updated;
};

export const persistSessionTerminalState = (
  sessionId: string,
  reason: SessionTerminalReason,
  options: { agentId?: string | null } = {}
): Promise<boolean> => updateSessionTerminalState(sessionId, { ...options, reason });

export const clearSessionTerminalState = (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): Promise<boolean> =>
  updateSessionTerminalState(sessionId, { agentId, explicitSessionPath, reason: null });

export const readSessionTerminalReason = (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): SessionTerminalReason | null => {
  for (const configPath of getSessionConfigPaths(sessionId, agentId, explicitSessionPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
      if (
        config.terminalReason === 'completed' ||
        config.terminalReason === 'stopped' ||
        config.terminalReason === 'cancelled'
      ) {
        return config.terminalReason;
      }
      // Read-only migration compatibility. Every subsequent lifecycle write removes these fields.
      if (config.pausedByUser === true && config.pauseReason === 'user_stop') {
        return 'stopped';
      }
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[SessionLifecycleState] Failed to read state ${configPath}:`, error);
      }
    }
  }
  return null;
};

export const isSessionPersistentlyTerminal = (
  sessionId: string,
  agentId?: string | null,
  explicitSessionPath?: string | null
): boolean => readSessionTerminalReason(sessionId, agentId, explicitSessionPath) !== null;
