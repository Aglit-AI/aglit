import { useCallback, useEffect, useRef } from 'react';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';

type RecoveryResult = { id?: unknown; available?: unknown; repaired?: unknown };

/** A missing shared runtime permits native fallback; a running repair never does. */
export function useMobileWebSessionRecovery(webViewRef: any) {
  const pending = useRef(new Map<string, (result: boolean | null) => void>());
  const sequence = useRef(0);
  useEffect(
    () => () => {
      for (const resolve of pending.current.values()) resolve(false);
      pending.current.clear();
    },
    []
  );
  const receive = useCallback((result: RecoveryResult) => {
    if (typeof result.id !== 'string') return;
    pending.current.get(result.id)?.(result.available === false ? null : result.repaired === true);
  }, []);
  const request = useCallback(
    (deviceId: string, reason: string): Promise<boolean | null> => {
      if (!webViewRef.current?.injectJavaScript) return Promise.resolve(null);
      const id = `remote-repair-${++sequence.current}`;
      return new Promise(resolve => {
        const finish = (result: boolean | null) => {
          clearTimeout(timer);
          pending.current.delete(id);
          resolve(result);
        };
        // A suspended or stalled document cannot safely authorize a competing
        // repair. Return failure and let a later user retry resume the runtime.
        const timer = setTimeout(() => finish(false), 20_000);
        pending.current.set(id, finish);
        injectSafeMobileJavaScript(
          webViewRef.current,
          'shared-session-repair',
          `
        (function() {
          var id = ${JSON.stringify(id)};
          var repair = window.__aglitRepairRemoteSession;
          var respond = function(available, repaired) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'remoteSessionRepairResult', id: id,
              available: available, repaired: repaired
            }));
          };
          if (typeof repair !== 'function') { respond(false, false); return; }
          Promise.resolve(repair(${JSON.stringify(deviceId)}, ${JSON.stringify(reason)}))
            .then(function(repaired) { respond(true, repaired === true); })
            .catch(function() { respond(true, false); });
        })(); true;
      `
        );
      });
    },
    [webViewRef]
  );
  return { request, receive };
}
