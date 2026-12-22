import { useCallback, useEffect, useRef } from 'react';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';

type RecoveryResult = { id?: unknown; available?: unknown; repaired?: unknown };

/**
 * null: no shared runtime. false: its repair ended without a session. Both permit native
 * fallback. 'timeout': the repair may still be running, which never does.
 */
type RepairOutcome = boolean | null | 'timeout';

export function useMobileWebSessionRecovery(webViewRef: any) {
  const pending = useRef(new Map<string, (result: RepairOutcome) => void>());
  const sequence = useRef(0);
  useEffect(
    () => () => {
      for (const resolve of pending.current.values()) resolve('timeout');
      pending.current.clear();
    },
    []
  );
  const receive = useCallback((result: RecoveryResult) => {
    if (typeof result.id !== 'string') return;
    pending.current.get(result.id)?.(result.available === false ? null : result.repaired === true);
  }, []);
  const request = useCallback(
    (deviceId: string, reason: string): Promise<RepairOutcome> => {
      if (!webViewRef.current?.injectJavaScript) return Promise.resolve(null);
      const id = `remote-repair-${++sequence.current}`;
      return new Promise(resolve => {
        const finish = (result: RepairOutcome) => {
          clearTimeout(timer);
          pending.current.delete(id);
          resolve(result);
        };
        // A suspended or stalled document cannot safely authorize a competing
        // repair. Report the timeout and let a later user retry resume the runtime.
        const timer = setTimeout(() => finish('timeout'), 20_000);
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
