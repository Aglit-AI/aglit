/** Navigation callbacks can describe history changes in the same document. */
export function buildMobileWebViewDocumentBridge(script: string, revision: string): string {
  return `(() => {
    const revision = ${JSON.stringify(revision)};
    if (window.__aglitNativeDocumentBridgeRevision === revision) return true;
    window.__aglitNativeDocumentBridgeRevision = revision;
    ${script}
    return true;
  })(); true;`;
}

/** The same native lifecycle signal for local and remote product documents. */
export function buildMobileWebViewAppStateScript(state: string, reason: string): string {
  return `window.__AGLIT_MOBILE_APP_STATE__=window.__aglitSurfaceHidden ? 'background' : ${JSON.stringify(state)};
window.dispatchEvent(new CustomEvent('aglitMobileAppStateChange',{detail:{state:window.__AGLIT_MOBILE_APP_STATE__,reason:${JSON.stringify(reason)}}}));true;`;
}

/** A retained WebView can be covered while the OS still reports the app as active. */
export function buildMobileSurfaceVisibilityScript(active: boolean, state: string): string {
  return `if (window.__aglitSurfaceHidden !== ${!active}) {
    window.__aglitSurfaceHidden = ${!active};
    ${buildMobileWebViewAppStateScript(state, 'surface-visibility')}
  } true;`;
}
