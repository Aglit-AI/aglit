import { useEffect, useRef, useState } from 'react';
import { readDocumentVisibility, subscribeToDocumentVisibility } from './useDocumentVisibility';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';

/** A changed URL/auth scope invalidates the old result synchronously, before chat can mount. */
export function useChatRouteTarget(
  key: string,
  ready: boolean,
  resolve: () => Promise<ChatRouteTarget | null>,
  apply: (target: ChatRouteTarget) => void
): 'loading' | 'ready' | 'unavailable' {
  const wasVisible = useRef(readDocumentVisibility());
  const [resumeRevision, setResumeRevision] = useState(0);
  const generation = useRef({ key, ready, resumeRevision, revision: 0 });
  if (
    generation.current.key !== key ||
    generation.current.ready !== ready ||
    generation.current.resumeRevision !== resumeRevision
  ) {
    generation.current = { key, ready, resumeRevision, revision: generation.current.revision + 1 };
  }
  const revision = generation.current.revision;
  const [result, setResult] = useState<{ revision: number; available: boolean } | null>(null);
  useEffect(() => {
    // Track delivered transitions directly: React may batch queued native background
    // and foreground events into one render after WKWebView resumes execution.
    return subscribeToDocumentVisibility(() => {
      const visible = readDocumentVisibility();
      const resumed = visible && !wasVisible.current;
      wasVisible.current = visible;
      // Failed/suspended loaders have no mounted chat to reconnect themselves.
      // Healthy chats retain their drafts and approval UI across foregrounding.
      if (resumed && ready && (result?.revision !== revision || !result.available)) {
        setResumeRevision(value => value + 1);
      }
    });
  }, [ready, result, revision]);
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
