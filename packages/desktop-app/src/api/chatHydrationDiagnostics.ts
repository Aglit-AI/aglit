/** Opt-in, content-free diagnostics for one explicit chat request scope. */
export const CHAT_HYDRATION_DIAGNOSTIC_SCOPE_KEY = 'aglit:chat-hydration-diagnostic-scope:v1';
export type ChatHydrationDiagnosticScope = {
  sessionId: string;
  deviceId: string;
  agentId: string;
  workspaceId: string;
};
const phases = [
  'queued',
  'request_started',
  'headers',
  'body_read_started',
  'body_read_complete',
  'json_parse_complete',
  'decrypt_started',
  'decrypt_complete',
  'resolved',
  'effect_cancelled',
  'store_update_started',
  'store_update_complete',
  'store_rejected',
  'mount_blocked',
  'mounted',
  'error',
] as const;
export type ChatHydrationPhase = (typeof phases)[number];
const codes = [
  'invalid_json',
  'decrypt_failed',
  'aborted',
  'request_failed',
  'conversation_missing',
  'scope_rejected',
  'store_failed',
  'document_hidden',
  'minimized',
  'outside_mount_range',
  'effect_cancelled',
  'diagnostic_measurement_failed',
] as const;
type Counters = {
  httpStatus?: number;
  bodyBytes?: number;
  payloadBytes?: number;
  conversationBytes?: number;
  messagesBytes?: number;
  toolsBytes?: number;
  messageCount?: number;
  toolCount?: number;
  topLevelFieldCount?: number;
  attempt?: number;
  storeChanged?: number;
  storePresent?: number;
  code?: (typeof codes)[number];
};
const counterKeys = [
  'httpStatus',
  'bodyBytes',
  'payloadBytes',
  'conversationBytes',
  'messagesBytes',
  'toolsBytes',
  'messageCount',
  'toolCount',
  'topLevelFieldCount',
  'attempt',
  'storeChanged',
  'storePresent',
] as const;
type Event = Counters & { phase: ChatHydrationPhase; elapsedMs: number };
const scopeKeys = ['sessionId', 'deviceId', 'agentId', 'workspaceId'] as const;
const MAX_EVENTS = 64;
const MAX_AGE_MS = 5 * 60_000;

export function isChatHydrationDiagnosticScope(
  value: unknown
): value is ChatHydrationDiagnosticScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === scopeKeys.length &&
    scopeKeys.every(
      key => typeof record[key] === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(record[key] as string)
    )
  );
}

export class ChatHydrationDiagnostics {
  private readonly startedAt = performance.now();
  private readonly events: Event[] = [];
  private readonly listeners = new Set<(snapshot: string) => void>();
  readonly scope: Readonly<ChatHydrationDiagnosticScope>;
  constructor(scope: ChatHydrationDiagnosticScope) {
    if (!isChatHydrationDiagnosticScope(scope)) throw new Error('Invalid diagnostic scope');
    this.scope = Object.freeze({ ...scope });
  }

  snapshot(): string {
    return JSON.stringify({ scope: this.scope, events: this.events });
  }

  subscribe(listener: (snapshot: string) => void): () => void {
    this.listeners.add(listener);
    try {
      listener(this.snapshot());
    } catch {
      /* Diagnostics never affect chat behavior. */
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private admittedElapsedMs(): number | null {
    if (this.events.length >= MAX_EVENTS) return null;
    const elapsedMs = Math.max(0, performance.now() - this.startedAt);
    return elapsedMs > MAX_AGE_MS ? null : elapsedMs;
  }

  mark(phase: ChatHydrationPhase, counters: Counters = {}): void {
    try {
      const elapsedMs = this.admittedElapsedMs();
      if (elapsedMs === null || !phases.includes(phase)) return;
      const event: Event = { phase, elapsedMs };
      // Copy an allowlist rather than retaining caller objects, errors or response contents.
      for (const key of counterKeys) {
        const value = counters[key];
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
          event[key] = value;
      }
      if (counters.code && codes.includes(counters.code)) event.code = counters.code;
      this.events.push(event);
      const snapshot = this.snapshot();
      for (const listener of this.listeners) {
        try {
          listener(snapshot);
        } catch {
          /* Isolate a detached diagnostic observer. */
        }
      }
    } catch {
      /* Fail open for diagnostics only; request/auth semantics stay unchanged. */
    }
  }

  payload(phase: ChatHydrationPhase, payload: unknown): void {
    try {
      if (this.admittedElapsedMs() === null) return;
      const record =
        payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
      const conversation = (record.conversation ?? record.chat) as
        | Record<string, unknown>
        | undefined;
      const bytes = (value: unknown): number => {
        const text = JSON.stringify(value) ?? '';
        if (text.length > 2_500_000) throw new Error('Diagnostic measurement limit');
        return new TextEncoder().encode(text).length;
      };
      this.mark(phase, {
        payloadBytes: bytes(payload),
        topLevelFieldCount: Object.keys(record).length,
        ...(conversation
          ? {
              conversationBytes: bytes(conversation),
              messageCount: Array.isArray(conversation.messages) ? conversation.messages.length : 0,
              toolCount: Array.isArray(conversation.toolExecutions)
                ? conversation.toolExecutions.length
                : 0,
              messagesBytes: bytes(conversation.messages),
              toolsBytes: bytes(conversation.toolExecutions),
            }
          : {}),
      });
    } catch {
      this.mark(phase, { code: 'diagnostic_measurement_failed' });
    }
  }

  body(text: string): void {
    try {
      if (this.admittedElapsedMs() === null) return;
      this.mark('body_read_complete', { bodyBytes: new TextEncoder().encode(text).length });
    } catch {
      this.mark('body_read_complete', { code: 'diagnostic_measurement_failed' });
    }
  }
}

let selected: ChatHydrationDiagnostics | null = null;
export function getChatHydrationDiagnostics(scope: unknown): ChatHydrationDiagnostics | null {
  try {
    if (typeof window === 'undefined') return null;
    const text = window.sessionStorage.getItem(CHAT_HYDRATION_DIAGNOSTIC_SCOPE_KEY);
    const configured: unknown = text && text.length <= 1024 ? JSON.parse(text) : null;
    if (!isChatHydrationDiagnosticScope(configured)) {
      selected = null;
      return null;
    }
    if (
      !isChatHydrationDiagnosticScope(scope) ||
      !scopeKeys.every(key => configured[key] === scope[key])
    )
      return null;
    if (!selected || !scopeKeys.every(key => selected?.scope[key] === configured[key])) {
      selected = new ChatHydrationDiagnostics({ ...configured });
    }
    return selected;
  } catch {
    selected = null;
    return null;
  }
}
