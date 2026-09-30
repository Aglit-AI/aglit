import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
const source = fs.readFileSync(
  new URL('./useMobileWebViewBridgeScript.ts', import.meta.url),
  'utf8'
);
const start = source.indexOf('      // Cold WebViews can hydrate');
const end = source.indexOf("      if (${JSON.stringify(surfaceMode === 'remote-surface'", start);
const code = source.slice(start, end).replace("${JSON.stringify(surfaceMode === 'chat')}", 'true');
function harness() {
  let tick;
  let reports = 0;
  let cleared = false;
  const window = {};
  vm.runInNewContext(code, {
    window,
    postDocumentState: () => reports++,
    setInterval: fn => {
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      cleared = true;
    },
  });
  return { window, tick: () => tick(), reports: () => reports, cleared: () => cleared };
}
test('reports hydration arriving after the original three second window', () => {
  const h = harness();
  for (let i = 0; i < 8; i++) h.tick();
  assert.equal(h.cleared(), false);
  h.window.__AGLIT_MAIN_DEBUG__ = {};
  h.tick();
  assert.equal(h.reports(), 9);
  assert.equal(h.cleared(), true);
  assert.equal(h.window.__aglitMobileChatReadinessInterval, null);
});
test('stops readiness polling when hydration never arrives', () => {
  const h = harness();
  for (let i = 0; i < 60; i++) h.tick();
  assert.equal(h.reports(), 60);
  assert.equal(h.cleared(), true);
});
