/**
 * One console line per failure, so a person or an agent testing through the UI can answer
 * "what failed since the page opened" by filtering the console for two fixed prefixes:
 *
 *   [aglit-load-failed] {...}    something did not load: its read failed, or it passed its deadline
 *   [aglit-action-failed] {...}  a control a person pressed did not do what it said
 *                                (Cancel task, Reassign, Approve…); written by the card that ran it
 *
 *   [aglit-send-failed] {...}    a typed chat message did not reach the device; its composer
 *                                keeps the text and shows "Not sent" with the same reason
 *
 * After the prefix comes one JSON object on the same line:
 *   what     stable name of the surface or action: "chat-pane", "dock-chat", "cancel-task"
 *   reason   why, in plain words, when known
 *   at       ISO time
 *   plus only these ids when known: ticket, deviceId, employeeId, sessionId, waitedMs
 * Never message text, security codes, tokens or keys.
 *
 * The same records are kept, oldest first, in window.__aglitFailures (last 200).
 * In the DOM the matching markers are data-load-state="loading|failed|ready" and, on an
 * action's result line, data-action / data-result / data-ticket.
 */
export const LOAD_FAILED_PREFIX = '[aglit-load-failed]';
export const ACTION_FAILED_PREFIX = '[aglit-action-failed]';
export const SEND_FAILED_PREFIX = '[aglit-send-failed]';

export type FailureIds = {
  ticket?: string | null; deviceId?: string | null; employeeId?: string | null; sessionId?: string | null;
};
export type FailureDetail = FailureIds & { what: string; reason?: string; waitedMs?: number };
export type FailureRecord = { kind: 'load' | 'action' | 'send'; what: string; reason: string; at: string; waitedMs?: number } & {
  [Id in keyof FailureIds]?: string;
};

const MAX_KEPT = 200;
const MAX_REASON = 200;
const ID_FIELDS = ['ticket', 'deviceId', 'employeeId', 'sessionId'] as const;

function report(kind: FailureRecord['kind'], prefix: string, detail: FailureDetail): FailureRecord {
  const reason = (detail.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) || 'unknown';
  const record: FailureRecord = { kind, what: detail.what, reason, at: new Date().toISOString() };
  if (typeof detail.waitedMs === 'number' && Number.isFinite(detail.waitedMs)) record.waitedMs = Math.round(detail.waitedMs);
  for (const field of ID_FIELDS) {
    const value = detail[field];
    if (typeof value === 'string' && value) record[field] = value;
  }
  const { kind: _kind, ...line } = record;
  console.error(`${prefix} ${JSON.stringify(line)}`);
  if (typeof window !== 'undefined') {
    const holder = window as unknown as { __aglitFailures?: FailureRecord[] };
    const kept = holder.__aglitFailures ?? (holder.__aglitFailures = []);
    kept.push(record);
    if (kept.length > MAX_KEPT) kept.splice(0, kept.length - MAX_KEPT);
  }
  return record;
}

/** Something did not load. Call once per failure, not once per render. */
export const reportLoadFailure = (detail: FailureDetail) => report('load', LOAD_FAILED_PREFIX, detail);
/** A control a person pressed did not do what it said. Call once per failed attempt. */
export const reportActionFailure = (detail: FailureDetail) => report('action', ACTION_FAILED_PREFIX, detail);
/** A typed chat message did not reach the device. Call once per failed send. */
export const reportSendFailure = (detail: FailureIds & { reason?: string }) =>
  report('send', SEND_FAILED_PREFIX, { what: 'chat-message', ...detail });
