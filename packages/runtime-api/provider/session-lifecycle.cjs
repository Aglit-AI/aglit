"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSessionLifecycleService = createSessionLifecycleService;
/** Terminal-state policy over the platform admitted local store. */
function createSessionLifecycleService(storage) {
    const MAX_SESSION_STOP_AUDIT_RECORDS = 20;
    // Native capabilities are invalidated synchronously before durable terminal writes.
    // A listener cannot delay or cancel Stop persistence, and clearing a terminal state
    // never resurrects a previously approved lease.
    const terminalListeners = new Set();
    const onSessionTerminalState = (listener) => {
        terminalListeners.add(listener);
        return () => {
            terminalListeners.delete(listener);
        };
    };
    const getSessionConfigPaths = storage.configPaths.bind(storage);
    const updateSessionTerminalState = async (sessionId, options = {}) => {
        let updated = false;
        for (const configPath of getSessionConfigPaths(sessionId, options.employeeId, options.explicitSessionPath)) {
            try {
                const parsed = await storage.readAsync(configPath);
                const { pausedByUser: _legacyPausedByUser, pauseReason: _legacyPauseReason, pausedAt: _legacyPausedAt, ...withoutLegacyPause } = parsed;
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
                const hasLegacyPauseState = 'pausedByUser' in parsed || 'pauseReason' in parsed || 'pausedAt' in parsed;
                if (parsed.terminalReason === nextReason && !hasLegacyPauseState && !options.stopAudit) {
                    continue;
                }
                await storage.write(configPath, {
                    ...withoutLegacyPause,
                    terminalReason: nextReason,
                    terminalAt: nextReason ? Date.now() : null,
                    ...(options.stopAudit ? { stopAudit: nextStopAudit } : {}),
                    updatedAt: new Date().toISOString(),
                });
                updated = true;
            }
            catch (error) {
                if (error.code !== 'ENOENT') {
                    console.warn(`[SessionLifecycleState] Failed to persist terminal state ${configPath}:`, error);
                }
            }
        }
        return updated;
    };
    const persistSessionTerminalState = (sessionId, reason, options = {}) => {
        for (const listener of terminalListeners) {
            try {
                listener(sessionId, options.employeeId, reason);
            }
            catch {
                console.warn('[SessionLifecycleState] Native terminal cleanup failed');
            }
        }
        return updateSessionTerminalState(sessionId, { ...options, reason });
    };
    const clearSessionTerminalState = (sessionId, employeeId, explicitSessionPath) => updateSessionTerminalState(sessionId, { employeeId, explicitSessionPath, reason: null });
    /** An admitted queued turn supersedes completion of the previous turn, never a user Stop. */
    const clearCompletedSessionTerminalState = async (sessionId, employeeId, explicitSessionPath) => {
        for (const configPath of getSessionConfigPaths(sessionId, employeeId, explicitSessionPath)) {
            // Read inside the config write queue so a Stop written while dispatch waits survives.
            await storage.patch(configPath, current => current.terminalReason === 'completed'
                ? { terminalReason: null, terminalAt: null, updatedAt: new Date().toISOString() }
                : null);
        }
    };
    const readSessionTerminalReason = (sessionId, employeeId, explicitSessionPath, invocationStartedAt) => {
        for (const configPath of getSessionConfigPaths(sessionId, employeeId, explicitSessionPath)) {
            try {
                const config = storage.read(configPath);
                // Read-only migration compatibility. Every subsequent lifecycle write removes these fields.
                if (config.pausedByUser === true && config.pauseReason === 'user_stop') {
                    return 'stopped';
                }
                // A resumed primary turn can suppress duplicate message logging and retain the prior
                // turn's completion marker. It cannot end a provider invocation that started later.
                // Stops/cancellations remain session-wide barriers, independent of process liveness.
                if (config.terminalReason === 'completed' &&
                    typeof config.terminalAt === 'number' &&
                    Number.isFinite(config.terminalAt) &&
                    typeof invocationStartedAt === 'number' &&
                    Number.isFinite(invocationStartedAt) &&
                    config.terminalAt < invocationStartedAt) {
                    return null;
                }
                if (config.terminalReason === 'completed' ||
                    config.terminalReason === 'stopped' ||
                    config.terminalReason === 'cancelled') {
                    return config.terminalReason;
                }
                return null;
            }
            catch (error) {
                if (error.code !== 'ENOENT') {
                    console.warn(`[SessionLifecycleState] Failed to read state ${configPath}:`, error);
                }
            }
        }
        return null;
    };
    const isSessionPersistentlyTerminal = (sessionId, employeeId, explicitSessionPath) => readSessionTerminalReason(sessionId, employeeId, explicitSessionPath) !== null;
    return { onSessionTerminalState, persistSessionTerminalState, clearSessionTerminalState, clearCompletedSessionTerminalState, readSessionTerminalReason, isSessionPersistentlyTerminal };
}
