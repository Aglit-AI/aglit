export interface SessionLifecycleStorage {
  configPaths(sessionId: string, employeeId?: string | null, explicitSessionPath?: string | null): string[];
  read(configPath: string): Record<string, unknown>;
  readAsync(configPath: string): Promise<Record<string, unknown>>;
  write(configPath: string, config: Record<string, unknown>): Promise<unknown>;
  patch(configPath: string, update: (current: Record<string, unknown>) => Record<string, unknown> | null): Promise<unknown>;
}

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
export declare function createSessionLifecycleService(storage: SessionLifecycleStorage): {
    onSessionTerminalState: (listener: (sessionId: string, employeeId?: string | null, reason?: SessionTerminalReason) => void) => (() => void);
    persistSessionTerminalState: (sessionId: string, reason: SessionTerminalReason, options?: {
        employeeId?: string | null;
        stopAudit?: Omit<SessionStopAuditRecord, "timestamp" | "taskBinding"> & {
            timestamp?: string;
            taskBinding?: SessionStopAuditRecord["taskBinding"];
        };
    }) => Promise<boolean>;
    clearSessionTerminalState: (sessionId: string, employeeId?: string | null, explicitSessionPath?: string | null) => Promise<boolean>;
    clearCompletedSessionTerminalState: (sessionId: string, employeeId?: string | null, explicitSessionPath?: string | null) => Promise<void>;
    readSessionTerminalReason: (sessionId: string, employeeId?: string | null, explicitSessionPath?: string | null, invocationStartedAt?: number) => SessionTerminalReason | null;
    isSessionPersistentlyTerminal: (sessionId: string, employeeId?: string | null, explicitSessionPath?: string | null) => boolean;
};
