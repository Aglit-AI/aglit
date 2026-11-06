import { employeeStoragePath } from '../identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';

import { patchSessionConfigFile, writeSessionConfigFile } from './session-config-utils';

export type SessionTerminalReason = 'completed' | 'stopped' | 'cancelled';

export type SessionStopAuditRecord = {
  timestamp: string;
  routeToolOrigin: 'chat_stop_route' | 'p1_system_stop_session';
  requestedTarget: {
    sessionId: string;
    employeeId: string | null;
  };
  taskBinding: {
    taskId: string | null;
  };
  explicitUserActionSource: 'stop_button' | 'voice_stop' | 'tool_stop';
};

export function createSessionLifecycleService(runtimePaths: { getUserDataPath(): string }) {
  const MAX_SESSION_STOP_AUDIT_RECORDS = 20;

  // Native capabilities are invalidated synchronously before durable terminal writes.
  // A listener cannot delay or cancel Stop persistence, and clearing a terminal state
  // never resurrects a previously approved lease.
  const terminalListeners = new Set<(sessionId: string, employeeId?: string | null, reason?: SessionTerminalReason) => void>();
  const onSessionTerminalState = (
    listener: (sessionId: string, employeeId?: string | null, reason?: SessionTerminalReason) => void
  ): (() => void) => {
    terminalListeners.add(listener);
    return () => {
      terminalListeners.delete(listener);
    };
  };

  const getSessionConfigPaths = (
    sessionId: string,
    employeeId?: string | null,
    explicitSessionPath?: string | null
  ): string[] => {
    const paths = new Set<string>();
    if (explicitSessionPath) paths.add(path.join(explicitSessionPath, 'session-config.json'));
    if (employeeId) {
      paths.add(
        employeeStoragePath(runtimePaths.getUserDataPath(), employeeId, 'sessions', sessionId, 'session-config.json')
      );
    }
    paths.add(path.join(runtimePaths.getUserDataPath(), 'sessions', sessionId, 'session-config.json'));
    return [...paths];
  };

  const updateSessionTerminalState = async (
    sessionId: string,
    options: {
      employeeId?: string | null;
      explicitSessionPath?: string | null;
      reason?: SessionTerminalReason | null;
      stopAudit?: Omit<SessionStopAuditRecord, 'timestamp' | 'taskBinding'> & {
        timestamp?: string;
        taskBinding?: SessionStopAuditRecord['taskBinding'];
      };
    } = {}
  ): Promise<boolean> => {
    let updated = false;
    for (const configPath of getSessionConfigPaths(
      sessionId,
      options.employeeId,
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
        const existingStopAudit = Array.isArray(parsed.stopAudit)
          ? parsed.stopAudit.filter(entry => entry && typeof entry === 'object')
          : [];
        const nextStopAudit = options.stopAudit
          ? [
              ...existingStopAudit,
              {
                ...options.stopAudit,
                timestamp: options.stopAudit.timestamp ?? new Date().toISOString(),
                taskBinding: options.stopAudit.taskBinding ?? {
                  taskId: typeof parsed.taskId === 'string' ? parsed.taskId : null,
                },
              },
            ].slice(-MAX_SESSION_STOP_AUDIT_RECORDS)
          : existingStopAudit;
        const hasLegacyPauseState =
          'pausedByUser' in parsed || 'pauseReason' in parsed || 'pausedAt' in parsed;
        if (parsed.terminalReason === nextReason && !hasLegacyPauseState && !options.stopAudit) {
          continue;
        }
        await writeSessionConfigFile(configPath, {
          ...withoutLegacyPause,
          terminalReason: nextReason,
          terminalAt: nextReason ? Date.now() : null,
          ...(options.stopAudit ? { stopAudit: nextStopAudit } : {}),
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

  const persistSessionTerminalState = (
    sessionId: string,
    reason: SessionTerminalReason,
    options: {
      employeeId?: string | null;
      stopAudit?: Omit<SessionStopAuditRecord, 'timestamp' | 'taskBinding'> & {
        timestamp?: string;
        taskBinding?: SessionStopAuditRecord['taskBinding'];
      };
    } = {}
  ): Promise<boolean> => {
    for (const listener of terminalListeners) {
      try {
        listener(sessionId, options.employeeId, reason);
      } catch {
        console.warn('[SessionLifecycleState] Native terminal cleanup failed');
      }
    }
    return updateSessionTerminalState(sessionId, { ...options, reason });
  };

  const clearSessionTerminalState = (
    sessionId: string,
    employeeId?: string | null,
    explicitSessionPath?: string | null
  ): Promise<boolean> =>
    updateSessionTerminalState(sessionId, { employeeId, explicitSessionPath, reason: null });

  /** An admitted queued turn supersedes completion of the previous turn, never a user Stop. */
  const clearCompletedSessionTerminalState = async (
    sessionId: string,
    employeeId?: string | null,
    explicitSessionPath?: string | null
  ): Promise<void> => {
    for (const configPath of getSessionConfigPaths(sessionId, employeeId, explicitSessionPath)) {
      // Read inside the config write queue so a Stop written while dispatch waits survives.
      await patchSessionConfigFile(configPath, current =>
        current.terminalReason === 'completed'
          ? { terminalReason: null, terminalAt: null, updatedAt: new Date().toISOString() }
          : null
      );
    }
  };

  const readSessionTerminalReason = (
    sessionId: string,
    employeeId?: string | null,
    explicitSessionPath?: string | null,
    invocationStartedAt?: number
  ): SessionTerminalReason | null => {
    for (const configPath of getSessionConfigPaths(sessionId, employeeId, explicitSessionPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
        // Read-only migration compatibility. Every subsequent lifecycle write removes these fields.
        if (config.pausedByUser === true && config.pauseReason === 'user_stop') {
          return 'stopped';
        }

        // A resumed primary turn can suppress duplicate message logging and retain the prior
        // turn's completion marker. It cannot end a provider invocation that started later.
        // Stops/cancellations remain session-wide barriers, independent of process liveness.
        if (
          config.terminalReason === 'completed' &&
          typeof config.terminalAt === 'number' &&
          Number.isFinite(config.terminalAt) &&
          typeof invocationStartedAt === 'number' &&
          Number.isFinite(invocationStartedAt) &&
          config.terminalAt < invocationStartedAt
        ) {
          return null;
        }
        if (
          config.terminalReason === 'completed' ||
          config.terminalReason === 'stopped' ||
          config.terminalReason === 'cancelled'
        ) {
          return config.terminalReason;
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

  const isSessionPersistentlyTerminal = (
    sessionId: string,
    employeeId?: string | null,
    explicitSessionPath?: string | null
  ): boolean => readSessionTerminalReason(sessionId, employeeId, explicitSessionPath) !== null;

  return { onSessionTerminalState, persistSessionTerminalState, clearSessionTerminalState, clearCompletedSessionTerminalState, readSessionTerminalReason, isSessionPersistentlyTerminal };
}
