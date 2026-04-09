/**
 * Lightweight smoke test for low-latency live-stream input prerequisites.
 *
 * This runs against the live desktop dev server via IPC/TestHarness and verifies:
 * - browser click at real coordinates focuses the intended input
 * - browser typing writes into the focused input
 * - desktop cursor move/click actions succeed
 *
 * Run with:
 *   AGLIT_E2E_IPC_HEALTH=1 node packages/desktop-app/api/src/services/live-stream/webrtc-input-smoke.e2e.mjs
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TARGET_URL = 'https://example.com';

function fail(message) {
  throw new Error(message);
}

function parseJsonObjectFromText(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) {
    fail('Missing JSON response text');
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to extract the embedded JSON object from mixed output.
  }

  const objectStart = trimmed.indexOf('{');
  const objectEnd = trimmed.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) {
    return JSON.parse(trimmed.slice(objectStart, objectEnd + 1));
  }

  fail(`Unable to parse JSON payload from response: ${trimmed}`);
}

function parseJsonValueFromText(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) {
    fail('Missing JSON response text');
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to extract the embedded JSON object from mixed output.
  }

  const objectStart = trimmed.indexOf('{');
  const objectEnd = trimmed.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) {
    return JSON.parse(trimmed.slice(objectStart, objectEnd + 1));
  }

  return trimmed;
}

function unwrapBrowserExecuteResult(text) {
  const parsed = parseJsonValueFromText(text);
  if (parsed && typeof parsed === 'object' && 'result' in parsed) {
    return parsed.result;
  }
  return parsed;
}

function normalizeScalarResult(text) {
  const unwrapped = unwrapBrowserExecuteResult(text);
  const trimmed = String(unwrapped ?? '').trim();
  const match = trimmed.match(/Result:\s*(.*)$/s);
  if (match?.[1]) {
    return match[1].trim().replace(/^"(.*)"$/s, '$1');
  }
  return trimmed.replace(/^"(.*)"$/s, '$1');
}

async function main() {
  console.log('Live-stream input smoke');
  console.log('='.repeat(32));

  const available = await harness.ensureServerAvailable({
    throwOnFailure: true,
    timeoutMs: 15000,
    attempts: 2,
    delayMs: 1000,
  });
  if (!available) {
    fail('Desktop server unavailable');
  }

  const agent = await harness.createTestAgent({
    id: `test-webrtc-input-smoke-${Date.now().toString(36)}`,
    name: `WebRTC Input Smoke ${Date.now()}`,
    shortDescription: 'Smoke test agent for live-stream input verification',
    toolIds: ['p1_browser', 'p1_desktop'],
  });

  try {
    const navResult = await harness.executeTool(
      'p1_browser',
      { action: 'navigate', url: TARGET_URL },
      agent.id,
      { timeout: 60000 }
    );
    if (!navResult.success) {
      fail(`Browser navigate failed: ${navResult.error ?? navResult.response}`);
    }

    const browserWindowId = harness.extractWindowId(navResult);
    if (!browserWindowId) {
      fail('Browser navigate did not return a windowId');
    }

    const tabsResult = await harness.executeTool(
      'p1_browser',
      { action: 'list_tabs', windowId: browserWindowId },
      agent.id,
      { timeout: 30000 }
    );
    if (!tabsResult.success) {
      fail(`List tabs failed: ${tabsResult.error ?? tabsResult.response}`);
    }

    const tabs = tabsResult.rawResult?._meta?.tabs ?? tabsResult.rawResult?.tabs ?? [];
    const navMetaTabIdRaw =
      navResult.rawResult?._meta?.tabId ??
      navResult.rawResult?.tabId ??
      navResult.rawResult?._meta?.metadata?.tabId;
    const navMetaTabId =
      typeof navMetaTabIdRaw === 'number'
        ? navMetaTabIdRaw
        : typeof navMetaTabIdRaw === 'string' && navMetaTabIdRaw.trim()
          ? Number(navMetaTabIdRaw)
          : undefined;
    const activeTab =
      Array.isArray(tabs) ? tabs.find(tab => tab?.isActive) ?? tabs.find(tab => tab?.tabId) : null;
    const activeTabId = activeTab?.tabId;
    const resolvedTabId = typeof activeTabId === 'number' ? activeTabId : navMetaTabId;
    if (typeof resolvedTabId !== 'number' || Number.isNaN(resolvedTabId)) {
      fail(
        `Unable to resolve active browser tab. Raw tabs result: ${JSON.stringify(tabs)} nav meta tabId: ${String(navMetaTabIdRaw)}`
      );
    }

    const browserTarget = {
      windowId: browserWindowId,
      tabId: resolvedTabId,
    };

    const setupResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        ...browserTarget,
        code: `(() => {
          let input = document.getElementById('aglit-webrtc-smoke-input');
          if (!(input instanceof HTMLInputElement)) {
            input = document.createElement('input');
            input.id = 'aglit-webrtc-smoke-input';
            input.setAttribute('data-aglit-test', 'webrtc-input-smoke');
            input.placeholder = 'type here';
            input.style.position = 'fixed';
            input.style.top = '24px';
            input.style.left = '24px';
            input.style.width = '280px';
            input.style.height = '40px';
            input.style.zIndex = '2147483647';
            document.body.prepend(input);
          }
          input.value = '';
          input.blur();
          const rect = input.getBoundingClientRect();
          return JSON.stringify({
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
            activeElementId: document.activeElement?.id ?? null,
          });
        })();`,
      },
      agent.id,
      { timeout: 30000 }
    );
    if (!setupResult.success) {
      fail(`Browser setup failed: ${setupResult.error ?? setupResult.response}`);
    }

    const setupPayloadRaw = unwrapBrowserExecuteResult(setupResult.response);
    const setupPayload =
      typeof setupPayloadRaw === 'string' ? parseJsonObjectFromText(setupPayloadRaw) : setupPayloadRaw;
    console.log(`Browser input center: (${setupPayload.x}, ${setupPayload.y})`);

    const clickResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'click',
        ...browserTarget,
        x: setupPayload.x,
        y: setupPayload.y,
        clickType: 'left',
      },
      agent.id,
      { timeout: 30000 }
    );
    if (!clickResult.success) {
      fail(`Browser click failed: ${clickResult.error ?? clickResult.response}`);
    }

    const focusVerify = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        ...browserTarget,
        code: "document.activeElement?.id ?? ''",
      },
      agent.id,
      { timeout: 30000 }
    );
    if (!focusVerify.success) {
      fail(`Browser focus verification failed: ${focusVerify.error ?? focusVerify.response}`);
    }
    const activeElementId = normalizeScalarResult(focusVerify.response);
    if (activeElementId !== 'aglit-webrtc-smoke-input') {
      fail(`Browser click did not focus the smoke input. Active element: ${focusVerify.response}`);
    }

    const typedText = `aglit-webrtc-smoke-${Date.now().toString(36)}`;
    const typeResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'type_text',
        ...browserTarget,
        text: typedText,
      },
      agent.id,
      { timeout: 30000 }
    );
    if (!typeResult.success) {
      fail(`Browser type_text failed: ${typeResult.error ?? typeResult.response}`);
    }

    const valueVerify = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        ...browserTarget,
        code: "document.getElementById('aglit-webrtc-smoke-input')?.value ?? ''",
      },
      agent.id,
      { timeout: 30000 }
    );
    if (!valueVerify.success) {
      fail(`Browser value verification failed: ${valueVerify.error ?? valueVerify.response}`);
    }
    const typedValue = normalizeScalarResult(valueVerify.response);
    if (typedValue !== typedText) {
      fail(`Browser typed value mismatch. Expected "${typedText}" got "${valueVerify.response}"`);
    }

    console.log(`Browser typing verified: ${typedText}`);

    const desktopMoveResult = await harness.executeTool(
      'p1_desktop',
      { action: 'move_cursor', x: 80, y: 80 },
      agent.id,
      { timeout: 30000 }
    );
    if (!desktopMoveResult.success) {
      fail(`Desktop move_cursor failed: ${desktopMoveResult.error ?? desktopMoveResult.response}`);
    }

    const desktopClickResult = await harness.executeTool(
      'p1_desktop',
      { action: 'click', x: 80, y: 80, clickType: 'left' },
      agent.id,
      { timeout: 30000 }
    );
    if (!desktopClickResult.success) {
      fail(`Desktop click failed: ${desktopClickResult.error ?? desktopClickResult.response}`);
    }

    console.log('Desktop cursor move/click verified.');
    console.log('PASS');
  } finally {
    await harness.cleanup();
  }
}

main().catch(error => {
  console.error('FAIL');
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
