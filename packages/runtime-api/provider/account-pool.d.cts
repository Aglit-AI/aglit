export function poolChatKey(sessionPath: string, sessionId: string): string | undefined;
export function selectAccountIndex(input: { chatKey?: string; identity?(index: number): string; count: number; hash: number; sticky?: number; available(index: number): boolean }): number;
export function accountRetryAt(retryAfter: string | null, now: number, cooldownMs: number, quota: boolean): number;
export function accountAffinity(body: unknown, sessionId?: string | null): string | null;
