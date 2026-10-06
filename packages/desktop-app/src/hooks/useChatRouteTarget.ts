import { useEffect, useRef, useState } from 'react';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';

/** A changed URL/auth scope invalidates the old result synchronously, before chat can mount. */
export function useChatRouteTarget(
  key: string,
  ready: boolean,
  resolve: () => Promise<ChatRouteTarget | null>,
  apply: (target: ChatRouteTarget) => void
): 'loading' | 'ready' | 'unavailable' {
  const generation = useRef({ key, ready, revision: 0 });
  if (generation.current.key !== key || generation.current.ready !== ready) {
    generation.current = { key, ready, revision: generation.current.revision + 1 };
  }
  const revision = generation.current.revision;
  const [result, setResult] = useState<{ revision: number; available: boolean } | null>(null);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void resolve()
      .then(target => {
        if (cancelled) return;
        if (target) apply(target);
        setResult({ revision, available: Boolean(target) });
      })
      .catch(() => {
        if (!cancelled) setResult({ revision, available: false });
      });
    return () => {
      cancelled = true;
    };
  }, [revision, ready, resolve, apply]);
  return !ready || result?.revision !== revision
    ? 'loading'
    : result.available
      ? 'ready'
      : 'unavailable';
}
