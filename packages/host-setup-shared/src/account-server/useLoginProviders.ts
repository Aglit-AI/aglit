import {useCallback, useEffect, useRef, useState} from 'react';
import {discoverAccountLoginProviders, TemporaryLoginDiscoveryError, type AccountLoginDiscovery} from './discovery';

/** All login surfaces read the selected account server; errors never enable fallback providers. */
export function useLoginProviders(origin: string, enabled = true) {
  const [result, setResult] = useState<{origin: string; data?: AccountLoginDiscovery; error?: string; temporary?: boolean} | null>(null);
  const [retry, setRetry] = useState(0);
  const pending = useRef(false);
  const reload = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    setRetry(value => value + 1);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const controller = new AbortController();
    pending.current = true;
    setResult(null);
    void discoverAccountLoginProviders(origin, controller.signal).then(data => {
      if (live) setResult({origin, data});
    }).catch(error => {
      if (live) setResult({origin, error: 'Sign-in options could not be loaded. Try again.',
        temporary: error instanceof TemporaryLoginDiscoveryError});
    }).finally(() => {if (live) pending.current = false;});
    return () => {live = false; pending.current = false; controller.abort();};
  }, [origin, enabled, retry]);
  const current = result?.origin === origin ? result : null;
  return {providers: current?.data?.providers ?? [], discovery: current?.data,
    loading: enabled && !current, error: current?.error, temporaryError: current?.temporary === true, reload};
}
