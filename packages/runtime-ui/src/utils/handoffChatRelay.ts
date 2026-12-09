import { getRemoteUserEmail } from '../config/api-auth-storage';

/**
 * Team-wide hand-off views. When this browser can reach a computer that held an
 * earlier hop of a task but not the one holding a later hop, reads of the later
 * hop go through the reachable computer. The relaying computer requires the viewer
 * to be a participant of its own chat; the holder requires the relaying computer to
 * be in the task's chain and the viewer to be a participant of its chat.
 *
 * This registry only routes reads. It grants nothing: every relayed read is
 * authorized again on both computers.
 */
export type HandoffChatScope = { deviceId: string; employeeId: string; sessionId: string };
type Relay = { via: HandoffChatScope; employeeId: string };

const relays = new Map<string, Relay>();
const account = () => getRemoteUserEmail()?.trim().toLowerCase() ?? '';
const key = (deviceId: string, sessionId: string) => JSON.stringify([account(), deviceId, sessionId]);

export function rememberHandoffRelay(target: HandoffChatScope, via: HandoffChatScope) {
  if (!account() || target.deviceId === via.deviceId) return;
  relays.set(key(target.deviceId, target.sessionId), { via, employeeId: target.employeeId });
}

export function readHandoffRelay(deviceId: string | null | undefined, sessionId: string): Relay | null {
  if (!deviceId || !account()) return null;
  return relays.get(key(deviceId, sessionId)) ?? null;
}

export function forgetHandoffRelay(deviceId: string, sessionId: string) {
  relays.delete(key(deviceId, sessionId));
}

export function isHandoffRelayed(deviceId: string | null | undefined, sessionId: string | null | undefined) {
  return Boolean(sessionId && readHandoffRelay(deviceId, sessionId));
}

/** Why a read failed, in terms of reaching the computer. Decides whether a relay may help. */
export function isUnreachableChatRead(error: unknown): boolean {
  const failure = error as { status?: number; name?: string } | null;
  if (!failure || failure.name === 'AbortError') return false;
  // 404 is a real "no such chat" from a reachable computer.
  return failure.status !== 404;
}

/** A relayed hand-off read refused or failed; `code` is the relaying computer's bounded reason. */
export function handoffRelayCode(error: unknown): string | null {
  const failure = error as { code?: unknown; body?: { code?: unknown }; data?: { code?: unknown } } | null;
  const code = failure?.code ?? failure?.body?.code ?? failure?.data?.code;
  return typeof code === 'string' && /^handoff_[a-z_]+$/.test(code) ? code : null;
}
