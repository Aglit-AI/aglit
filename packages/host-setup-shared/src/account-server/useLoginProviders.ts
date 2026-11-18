import {useEffect, useState} from 'react';
import {discoverAccountLoginProviders, type AccountLoginDiscovery} from './discovery';

/** All login surfaces read the selected account server; errors never enable fallback providers. */
export function useLoginProviders(origin: string, enabled = true) {
  const [result, setResult] = useState<{origin: string; data?: AccountLoginDiscovery; error?: string} | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    setResult(null);
    void discoverAccountLoginProviders(origin, controller.signal).then(data => {
      if (live) setResult({origin, data});
    }).catch(() => {
      if (live) setResult({origin, error: 'Sign-in options could not be loaded. Try again.'});
    }).finally(() => clearTimeout(timer));
    return () => {live = false; clearTimeout(timer); controller.abort();};
  }, [origin, enabled, retry]);
  const current = result?.origin === origin ? result : null;
  return {providers: current?.data?.providers ?? [], discovery: current?.data,
    loading: enabled && !current, error: current?.error, reload: () => setRetry(value => value + 1)};
}
