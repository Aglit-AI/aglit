import { deviceCooldownRemaining, deviceLastReachableAt, subscribeToDeviceReachability } from '../../../utils/deviceReachability';

const BACKOFF_MS = [3_000, 6_000, 12_000, 15_000];

export function isHistoryTransportFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const status = Number((error as { status?: unknown } | null)?.status);
  // A page deadline can expire while the caller and the chat are still current.
  if (status >= 400 && status < 500) return status === 408;
  if (error instanceof Error && error.name === 'AbortError') return false;
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  if (/^(?:failed to fetch|load failed|networkerror when attempting to fetch resource[.]?|request timed out|the operation timed out[.]?)$/i.test(message)) return true;
  return status === 502 || status === 503 || status === 504 ||
    /computer updating|(?:computer|device|tunnel).{0,40}(?:unreachable|offline|disconnected)|bad gateway|service unavailable|gateway timeout|\b(?:502|503|504)\b/i.test(message);
}

function waitForDevice(deviceId: string, previousAnswer: number, delay: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    const unsubscribe = subscribeToDeviceReachability(deviceId, finish);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted || deviceLastReachableAt(deviceId) > previousAnswer) finish();
  });
}

export async function readHistoryWithRecovery<Result>(read: () => Promise<Result>, options: {
  deviceId?: string | null;
  signal?: AbortSignal;
  isCurrent: () => boolean;
  onReconnect?: () => void;
}): Promise<Result> {
  const { deviceId, signal, isCurrent, onReconnect } = options;
  for (let attempt = 0; ; attempt += 1) {
    const previousAnswer = deviceLastReachableAt(deviceId);
    try {
      const result = await read();
      if (result && typeof result === 'object' && 'success' in result && result.success === false &&
          'error' in result && isHistoryTransportFailure(result.error)) {
        throw new Error(String(result.error));
      }
      return result;
    } catch (error) {
      const delay = BACKOFF_MS[attempt];
      if (!deviceId || delay === undefined || signal?.aborted || !isCurrent() || !isHistoryTransportFailure(error)) throw error;
      onReconnect?.();
      await waitForDevice(deviceId, previousAnswer, Math.max(delay, deviceCooldownRemaining(deviceId)), signal);
      if (signal?.aborted || !isCurrent()) throw error;
    }
  }
}
