/** Fixed trusted-service guards. Only vendor discovery/transport startup repeats;
 * caller JavaScript, browser mutations and desktop input are always executed once. */
export const nativeBrowserDiscoveryReadinessSource = String.raw`
let aglitBrowserStartupDiagnostics = 0;
async function aglitBrowserDiscoveryReady(original, input) {
  const type = input?.params?.type;
  const discovery = ['get_browser','get_default_browser','get_browser_for_url','list_browsers'].includes(type);
  if (!discovery || !['execute','executeWithRecovery'].includes(input?.method)) return original(input);
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const result = await original(input);
      const value = input.method === 'executeWithRecovery' ? (result?.ok === true ? result.value : undefined) : result;
      if (type !== 'list_browsers' || !Array.isArray(value) || value.length) return result;
      last = new Error('Native browser backend is still starting.');
    } catch (error) {
      if (!['No browser is available','Browser is not available: chrome'].includes(error?.message)) throw error;
      last = error;
    }
    if (aglitBrowserStartupDiagnostics++ < 8) {
      try { const stamp=globalThis.nodeRepl?.setResponseMeta?.({ 'aglit/nativeStartupReadiness':
        { surface:'browser', reason:'backend-pending', attempt } }); stamp?.catch?.(()=>{}); } catch {}
    }
    if (attempt < 4) await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Native browser backend did not become ready; no browser action was executed.', { cause:last });
}
`;

export const nativeMacTransportReadinessSource = String.raw`
let aglitMacTransportReady;
let aglitMacStartupDiagnostics = 0;
function aglitNativeStartupReason(error) {
  let cursor = error; const seen = new Set(); const messages = [];
  for (let depth=0; cursor && depth<4 && !seen.has(cursor); depth++) {
    seen.add(cursor);
    if (cursor.code === -10000) return 'sender-denied';
    if (cursor.code === -10013) return 'version-mismatch';
    if (cursor.code === -10009) return 'permission-denied';
    if (cursor.code === -10014) return 'permission-pending';
    if (typeof cursor.message === 'string') messages.push(cursor.message);
    cursor = cursor.cause;
  }
  const text = messages.join(' ');
  if (/sender.*(?:not authenticated|unauthenticated)/i.test(text)) return 'sender-denied';
  if (/version mismatch|incompatible.*version/i.test(text)) return 'version-mismatch';
  if (/permissions? pending/i.test(text)) return 'permission-pending';
  if (/EACCES|EPERM|permission denied|permissions? not granted|operation not permitted/i.test(text)) return 'permission-denied';
  if (/native pipe startup failed|native pipe is unavailable|native pipe closed|native pipe connection timed out/i.test(text)) return 'transport-pending';
  return 'startup-failed';
}
async function aglitMacStartupReady(client) {
  if (aglitMacTransportReady) return aglitMacTransportReady;
  const pending = (async () => {
    for (let attempt=1; attempt<=3; attempt++) {
      try { await client.getTransport('CodexComputerUseIPC-5'); return; }
      catch (error) {
        const reason = aglitNativeStartupReason(error);
        if (aglitMacStartupDiagnostics++ < 8) {
          try { const stamp=globalThis.nodeRepl?.setResponseMeta?.({ 'aglit/nativeStartupReadiness':
            { surface:'desktop', reason, attempt } }); stamp?.catch?.(()=>{}); } catch {}
        }
        if (reason !== 'transport-pending' || attempt === 3)
          throw new Error('Native desktop startup unavailable (' + reason + '); no desktop action was executed.', { cause:error });
        await new Promise(resolve=>setTimeout(resolve,250));
      }
    }
  })();
  aglitMacTransportReady = pending;
  try { await pending; } catch (error) { if(aglitMacTransportReady===pending)aglitMacTransportReady=undefined; throw error; }
}
`;
