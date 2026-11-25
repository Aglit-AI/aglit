export function registerColdCodexHistoryCloser(home: string, close: () => Promise<void>): () => void;
export function withColdCodexHistoryHome<T>(home: string, operation: () => Promise<T>): Promise<T>;
export function reserveCodexHistoryHomeForLaunch(home: string): Promise<() => void>;
export function holdClosingCodexHistoryHome(home: string | undefined): void;
export function isCodexHistoryHomeBusy(home: string): boolean;
export function whenCodexHistoryHomeIdle(home: string): Promise<void>;
export function releaseCodexHistoryHomeLaunch(home: string | undefined): void;

export function registerCodexMemoryMaintenanceCloser(home: string, close: () => Promise<void>): () => void;
