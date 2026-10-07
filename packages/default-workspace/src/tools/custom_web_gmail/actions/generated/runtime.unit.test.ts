import assert from 'node:assert/strict';
import test from 'node:test';
import { captureRenderedResult, navigateInBackground, readPageInfo } from './runtime.ts';

const tabId = 41;
const url = 'https://mail.google.com/mail/u/0/#search/notification-proof';
const result = {
  success: true,
  action: 'search',
  tabId: String(tabId),
  url,
  screenshotPath: '/stale-navigation.png',
  data: { query: 'notification-proof' },
};
const frame = {
  success: true,
  target: { tabId: String(tabId) },
  result: {
    currentUrl: url,
    localScreenshotPath: '/fresh-rendered-result.png',
    imageAssetUri: '/session-assets/owner/session/fresh-rendered-result.png',
  },
};
const runtime = (view: unknown) => ({
  runTool: async (request: { args: Record<string, unknown> }) => {
    assert.deepEqual(request.args, { action: 'view', tabId });
    return view;
  },
  unwrapToolResult: (response: unknown) => response,
  sleep: async () => {},
});

test('Gmail child reads use the strict native browser inputs', async () => {
  const calls: Record<string, unknown>[] = [];
  const nativeRuntime = {
    runTool: async (request: { args: Record<string, unknown> }) => {
      calls.push(request.args);
      return request.args.action === 'navigate' ? { tabId } : { returnValue: { url } };
    },
    unwrapToolResult: (response: unknown) => response,
    sleep: async () => {},
  };
  await navigateInBackground(nativeRuntime, { tabId }, url, 'Gmail', {});
  await readPageInfo(nativeRuntime, { tabId }, 'Gmail');
  assert.deepEqual(calls[0], { action: 'navigate', tabId, url, openInBackground: true });
  assert.deepEqual(Object.keys(calls[1]).sort(), ['action', 'code', 'tabId']);
});

test('Gmail result retains the fresh original and its exact browser asset', async () => {
  const captured = await captureRenderedResult(runtime(frame), { tabId }, result);
  assert.equal(captured.screenshotPath, frame.result.localScreenshotPath);
  assert.equal(captured.capturePath, frame.result.localScreenshotPath);
  assert.deepEqual(captured.data, {
    query: 'notification-proof',
    proofCapture: { status: 'captured', assetUri: frame.result.imageAssetUri },
  });
});

test('capture failure removes stale proof while preserving the business outcome', async () => {
  const captured = await captureRenderedResult(
    runtime({ success: false }),
    { tabId },
    {
      ...result,
      action: 'send_email',
      data: { sent: true, messageId: 'existing-message' },
    }
  );
  assert.equal(captured.success, true);
  assert.equal(captured.data?.sent, true);
  assert.equal(captured.screenshotPath, undefined);
  assert.equal(captured.capturePath, undefined);
  assert.equal((captured.data?.proofCapture as { status: string }).status, 'unavailable');
});

test('a different tab or URL cannot become result proof', async () => {
  for (const view of [
    { ...frame, target: { tabId: '42' } },
    {
      ...frame,
      result: { ...frame.result, currentUrl: 'https://mail.google.com/mail/u/0/#inbox' },
    },
  ]) {
    const captured = await captureRenderedResult(runtime(view), { tabId }, result);
    assert.equal(captured.screenshotPath, undefined);
    assert.equal((captured.data?.proofCapture as { status: string }).status, 'unavailable');
  }
});

test('capture requires an owned tab and an original image asset', async () => {
  const missingAsset = { ...frame, result: { ...frame.result, imageAssetUri: '' } };
  for (const [target, view] of [
    [{}, frame],
    [{ tabId }, missingAsset],
  ] as const) {
    const captured = await captureRenderedResult(runtime(view), target, result);
    assert.equal(captured.screenshotPath, undefined);
    assert.equal((captured.data?.proofCapture as { status: string }).status, 'unavailable');
  }
});
