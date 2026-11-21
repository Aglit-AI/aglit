 import { useEffect, useRef, useState } from 'react';
import { readDocumentVisibility, subscribeToDocumentVisibility } from './useDocumentVisibility';
import { chatReadReconnectDelay } from '../utils/restoredChatRead';
import type { ChatRouteTarget } from '../utils/chatRouteTarget';

/** A changed URL/auth scope invalidates the old result synchronously, before chat can mount. */
export function useChatRouteTarget(
  key: string,
  ready: boolean,
  resolve: () => Promise<ChatRouteTarget | null>,
  apply: (target: ChatRouteTarget) => void,
  awaitingAuthentication = false
): 'loading' | 'ready' | 'unavailable' {
  const wasVisible = useRef(readDocumentVisibility());
  const [resumeRevision, setResumeRevision] = useState(0);
  const [authenticationMissRevision, setAuthenticationMissRevision] = useState<number | null>(null);
  const completedRevision = useRef<number | null>(null);
  const generation = useRef({ key, ready, awaitingAuthentication, resumeRevision, revision: 0 });
  if (
    generation.current.key !== key ||
    generation.current.ready !== ready ||
    generation.current.resumeRevision !== resumeRevision
  ) {
    generation.current = {
      key,
      ready,
      awaitingAuthentication,
      resumeRevision,
      revision: generation.current.revision + 1,
    };
  }
  // Transport readiness can drop during a same-scope reconnect. It is not an
  // authorization expiry: account/scope invalidation is already part of key.
  // Keep a completed chat mounted, and let an in-flight protected read finish.
  generation.current.awaitingAuthentication = awaitingAuthentication;
  const revision = generation.current.revision;
  // The explicit key owns the read generation. Parent callback identities can
  // change during bootstrap; they must not restart its read or its deadline.
  const callbacks = useRef({ resolve, apply });
  callbacks.current = { resolve, apply };
  const [result, setResult] = useState<{
    revision: number;
    available: boolean;
  } | null>(null);
  useEffect(() => {
    // Retry only an already-finished bootstrap miss. An in-flight protected read
    // can use the published credentials without being cancelled and restarted.
    if (!awaitingAuthentication && authenticationMissRevision === revision) {
      setResumeRevision(value => value + 1);
    }
  }, [awaitingAuthentication, authenticationMissRevision, revision]);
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
    // A fresh scoped read already authorized this generation. Bootstrap completion
    // adds native context; it does not require unmounting and rereading that chat.
    if (completedRevision.current === revision) return;
    let cancelled = false;
    let expired = false;
    let retryAttempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // A ready route can spend up to 30 seconds on each protected read attempt.
    // Missing bootstrap context has the shorter deadline.
    const deadline = setTimeout(() => {
      expired = true;
      clearTimeout(retryTimer);
      // The UI deadline is not an authorization expiry. A bounded protected read
      // can still finish after slow credential repair; effect cleanup continues
      // to discard results after navigation, auth loss, or a foreground retry.
      if (generation.current.revision === revision) setResult({ revision, available: false });
    }, ready ? 65_000 : 20_000);
    if (!ready) return () => clearTimeout(deadline);
    const read = () => void callbacks.current.resolve()
      .then(target => {
        if (cancelled || generation.current.revision !== revision) return;
        // An optimistic owner read may precede native credentials. Let bootstrap
        // revalidate it instead of briefly declaring a healthy cold chat unavailable.
        if (!target && generation.current.awaitingAuthentication) {
          setAuthenticationMissRevision(revision);
          return;
        }
        clearTimeout(deadline);
        if (target) {
          completedRevision.current = revision;
          callbacks.current.apply(target);
        }
        setResult({ revision, available: Boolean(target) });
      })
      .catch(error => {
        if (!cancelled && generation.current.revision === revision) {
          if (generation.current.awaitingAuthentication) {
            setAuthenticationMissRevision(revision);
            return;
          }
          const delay = chatReadReconnectDelay(error, retryAttempt);
          if (!expired && delay !== null) {
            retryAttempt += 1;
            const retry = () => {
              if (cancelled || expired || generation.current.revision !== revision) return;
              if (!readDocumentVisibility()) {
                retryTimer = setTimeout(retry, delay);
                return;
              }
              read();
            };
            retryTimer = setTimeout(retry, delay);
            return;
          }
          clearTimeout(deadline);
          setResult({ revision, available: false });
        }
      });
    read();
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      clearTimeout(retryTimer);
    };
  }, [revision, ready]);
  return result?.revision !== revision ? 'loading' : result.available ? 'ready' : 'unavailable';
}
