import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Staging and Dev only: one browser device-channel socket re-proves the same sign-in on
 * every message, and on those servers each proof is several engine round trips. Within one
 * socket, a session already proven current is reused for HOLD_MS. A revocation made anywhere
 * else takes effect on that socket within HOLD_MS; one made through the same socket clears
 * the hold at once. Production, plain HTTP and other sockets never share it.
 */
const HOLD_MS = 5_000;
const MAX_HELD = 16;
type Hold = Map<string, { session: unknown; until: number }>;
const holds = new AsyncLocalStorage<Hold>();

export const createChannelSessionHold = (): Hold => new Map();

export const runWithChannelSessionHold = <T>(hold: Hold, run: () => T): T => holds.run(hold, run);

const usable = (environment: string | undefined) => environment === 'staging' || environment === 'development';

export function heldChannelSession<T>(environment: string | undefined, token: string): T | undefined {
  const hold = holds.getStore();
  if (!hold || !usable(environment)) return undefined;
  const entry = hold.get(token);
  if (!entry) return undefined;
  if (entry.until <= Date.now()) { hold.delete(token); return undefined; }
  return entry.session as T;
}

export function holdChannelSession(environment: string | undefined, token: string, session: unknown): void {
  const hold = holds.getStore();
  if (!hold || !usable(environment)) return;
  if (hold.size >= MAX_HELD) hold.clear();
  hold.set(token, { session, until: Date.now() + HOLD_MS });
}

/** A sign-out or revocation through this socket must not be answered from the hold. */
export function forgetChannelSessions(): void {
  holds.getStore()?.clear();
}
