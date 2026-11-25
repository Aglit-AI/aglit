import { isRemoteScopeChangedAbort } from './remoteScopeAbort';

/**
 * What a failed desktop stream start means for the person watching:
 *   scope-changed  the selection changed mid-request; restart silently, no backoff
 *   offline        the computer said it cannot be reached; say so in one line
 *   transient      anything else; keep retrying quietly behind "Reconnecting…"
 */
export type DesktopStreamStartFailure = 'scope-changed' | 'offline' | 'transient';

const OFFLINE_MESSAGE = /not reachable|is offline|device offline/i;

/** Raw reason for the console log only. Never shown to people. */
export function desktopStreamStartFailureReason(error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'Unable to start the desktop stream.';
}

export function classifyDesktopStreamStartFailure(error: unknown): DesktopStreamStartFailure {
  if (isRemoteScopeChangedAbort(error)) return 'scope-changed';
  const value = (error && typeof error === 'object' ? error : {}) as { code?: unknown; reason?: unknown };
  if (value.code === 'device_unreachable' || value.reason === 'device_unreachable') return 'offline';
  return OFFLINE_MESSAGE.test(desktopStreamStartFailureReason(error)) ? 'offline' : 'transient';
}
