const { executeNativeControl, unwrapNativeControlResult } = require('@aglit-ai/sdk');
const { employeeId, makeSessionId } = require('./shared');

async function runBrowserExample() {
  const sessionId = makeSessionId('browser');
  const call = (args, reason) => executeNativeControl({
    toolName: 'p1_codex_browser', args, reason, employeeId, sessionId,
  });
  const nav = unwrapNativeControlResult(await call(
    { action: 'navigate', url: 'https://example.com', browserType: 'chrome' },
    'SDK example: load example.com'
  ));
  const tabId = nav?.tabId;
  if (!tabId) throw new Error('Native browser did not return an exact tab ID');
  const result = unwrapNativeControlResult(await call(
    { action: 'execute_javascript', tabId, code: 'document.title' },
    'SDK example: read page title'
  ));
  return { tabId, title: result?.returnValue ?? result?.result ?? null };
}

if (require.main === module) {
  runBrowserExample().then(result => console.log('[browser] success', result))
    .catch(error => { console.error('[browser] failed', error); process.exitCode = 1; });
}
module.exports = { runBrowserExample };
