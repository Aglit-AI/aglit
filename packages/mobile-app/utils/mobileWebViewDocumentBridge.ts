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
