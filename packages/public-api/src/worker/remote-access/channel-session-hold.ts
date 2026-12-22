import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One browser device-channel socket re-proves the same sign-in, and re-reads the same team
 * and computer authorization, on every message. Each of those is a call to an account
 * object, so a busy Console made several calls per relayed request. Within one socket, a
 * sign-in already proven current and an authorization read already answered are reused for
 * HOLD_MS. A sign-out, removal or transfer made anywhere else takes effect on that socket
 * within HOLD_MS; any change sent through the same socket clears the hold at once. Plain
 * HTTP requests, device-signed requests and other sockets never share it.
 */
const HOLD_MS = 5_000;
const MAX_HELD = 64;
/** Counts clears, so a read that was in flight when the socket sent a change is not kept. */
class Hold extends Map<string, { value: unknown; until: number }> {
  cleared = 0;
  override clear(): void { this.cleared += 1; super.clear(); }
}
const holds = new AsyncLocalStorage<Hold>();

export const createChannelSessionHold = (): Hold => new Hold();

export const runWithChannelSessionHold = <T>(hold: Hold, run: () => T): T => holds.run(hold, run);

function held(hold: Hold, key: string): { value: unknown } | undefined {
  const entry = hold.get(key);
  if (!entry) return undefined;
  if (entry.until <= Date.now()) { hold.delete(key); return undefined; }
  return entry;
}

function keep(hold: Hold, key: string, value: unknown): void {
  if (hold.size >= MAX_HELD) hold.clear();
  hold.set(key, { value, until: Date.now() + HOLD_MS });
}

export function heldChannelSession<T>(token: string): T | undefined {
  const hold = holds.getStore();
  return hold ? held(hold, 'session\n' + token)?.value as T | undefined : undefined;
}

export function holdChannelSession(token: string, session: unknown): void {
  const hold = holds.getStore();
  if (hold) keep(hold, 'session\n' + token, session);
}

/** A read-only authorization lookup, answered from this socket's hold when it is recent.
 * Only successful answers are kept, and each caller gets its own copy. */
export async function heldChannelRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const hold = holds.getStore();
  if (!hold) return read();
  const entry = held(hold, 'read\n' + key);
  if (entry) return structuredClone(entry.value) as T;
  const cleared = hold.cleared;
  const value = await read();
  if (hold.cleared === cleared) keep(hold, 'read\n' + key, structuredClone(value));
  return value;
}

/** Whether the current request arrived over a device-channel socket. */
export const inChannelSocket = (): boolean => holds.getStore() !== undefined;

/** A sign-out, revocation or any change sent through this socket must not be answered from the hold. */
export function forgetChannelSessions(): void {
  holds.getStore()?.clear();
}
