const extensionApi = globalThis.browser ?? globalThis.chrome;

const NETWORK_EVENT = 'aglit-safari:network';
const NETWORK_TEST_FINISHED_EVENT = 'aglit-safari:network-test-finished';
const RUN_NETWORK_TEST_EVENT = 'aglit-safari:run-network-test';
const DRIVER_COMMAND_SOURCE = 'aglit-safari-driver';
const DRIVER_RESPONSE_SOURCE = 'aglit-safari-extension';
const PAGE_BRIDGE_ID = 'aglit-safari-page-bridge';
const HARNESS_ROOT_ID = 'aglit-safari-root';
const HARNESS_INPUT_ID = 'aglit-safari-input';
const HARNESS_BUTTON_ID = 'aglit-safari-button';

let bridgeInjected = false;
let interactionEvents = [];
let interactionListenersAttached = false;

function sendRuntimeMessage(message) {
  return new Promise(resolve => {
    try {
      const maybePromise = extensionApi.runtime.sendMessage(message, response => {
        resolve(response);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve).catch(error => {
          resolve({ ok: false, error: error?.message || String(error) });
        });
      }
    } catch (error) {
      resolve({ ok: false, error: error?.message || String(error) });
    }
  });
}

function injectBridge() {
  if (bridgeInjected || document.documentElement == null) {
    return;
  }

  if (document.getElementById(PAGE_BRIDGE_ID)) {
    bridgeInjected = true;
    return;
  }

  const script = document.createElement('script');
  script.id = PAGE_BRIDGE_ID;
  script.src = extensionApi.runtime.getURL('page-bridge.js');
  script.async = false;
  script.onload = () => {
    script.remove();
  };
  (document.head || document.documentElement).appendChild(script);
  bridgeInjected = true;
}

function postDriverMessage(payload) {
  window.postMessage(
    {
      source: DRIVER_RESPONSE_SOURCE,
      ...payload,
      url: window.location.href,
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
    },
    '*'
  );
}

function getHarnessElements() {
  let root = document.getElementById(HARNESS_ROOT_ID);
  let input = document.getElementById(HARNESS_INPUT_ID);
  let button = document.getElementById(HARNESS_BUTTON_ID);

  if (root && input && button) {
    return { root, input, button };
  }

  root = document.createElement('div');
  root.id = HARNESS_ROOT_ID;
  root.style.position = 'fixed';
  root.style.left = '12px';
  root.style.top = '12px';
  root.style.zIndex = '2147483647';
  root.style.padding = '12px';
  root.style.background = '#111827';
  root.style.color = '#f9fafb';
  root.style.fontFamily = 'Menlo, monospace';
  root.style.fontSize = '12px';
  root.style.border = '1px solid #374151';
  root.style.borderRadius = '8px';
  root.style.boxShadow = '0 8px 24px rgba(0,0,0,0.25)';

  const title = document.createElement('div');
  title.textContent = 'Aglit Safari Harness';
  title.style.marginBottom = '8px';
  title.style.fontWeight = '700';

  input = document.createElement('input');
  input.id = HARNESS_INPUT_ID;
  input.type = 'text';
  input.placeholder = 'background typing target';
  input.style.width = '260px';
  input.style.display = 'block';
  input.style.marginBottom = '8px';

  button = document.createElement('button');
  button.id = HARNESS_BUTTON_ID;
  button.type = 'button';
  button.textContent = 'Click target';

  root.appendChild(title);
  root.appendChild(input);
  root.appendChild(button);
  (document.body || document.documentElement).appendChild(root);

  return { root, input, button };
}

function recordInteractionEvent(eventType, event, extra = {}) {
  interactionEvents.push({
    eventType,
    isTrusted: event?.isTrusted === true,
    hasFocus: document.hasFocus(),
    visibilityState: document.visibilityState,
    activeElement:
      document.activeElement && 'id' in document.activeElement
        ? document.activeElement.id || document.activeElement.tagName
        : null,
    value: extra.value ?? null,
    key: extra.key ?? null,
    timestamp: new Date().toISOString(),
  });
}

function ensureInteractionListeners() {
  if (interactionListenersAttached) {
    return;
  }
  const { input, button } = getHarnessElements();

  input.addEventListener('focus', event => recordInteractionEvent('focus', event));
  input.addEventListener('input', event =>
    recordInteractionEvent('input', event, { value: input.value })
  );
  input.addEventListener('change', event =>
    recordInteractionEvent('change', event, { value: input.value })
  );
  input.addEventListener('keydown', event =>
    recordInteractionEvent('keydown', event, { key: event.key, value: input.value })
  );
  button.addEventListener('click', event => recordInteractionEvent('click', event));

  interactionListenersAttached = true;
}

async function runInteractionTest() {
  injectBridge();
  interactionEvents = [];

  const { input, button } = getHarnessElements();
  ensureInteractionListeners();

  input.focus();
  input.value = '';
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', bubbles: true }));
  input.value = 'typed from extension in a background tab';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));

  return {
    ok: true,
    backgroundSignal: {
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
    },
    finalValue: input.value,
    eventCount: interactionEvents.length,
    events: interactionEvents,
  };
}

async function runNetworkTest() {
  injectBridge();

  const requestId = `req_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const result = await new Promise(resolve => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener(NETWORK_TEST_FINISHED_EVENT, onFinished);
      resolve({
        ok: false,
        error: 'Timed out waiting for the page bridge to finish the network test',
      });
    }, 6000);

    function onFinished(event) {
      if (event.detail?.requestId !== requestId || settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutId);
      window.removeEventListener(NETWORK_TEST_FINISHED_EVENT, onFinished);
      resolve({
        ok: true,
        detail: event.detail,
      });
    }

    window.addEventListener(NETWORK_TEST_FINISHED_EVENT, onFinished);
    window.dispatchEvent(
      new CustomEvent(RUN_NETWORK_TEST_EVENT, {
        detail: {
          requestId,
        },
      })
    );
  });

  return {
    ...result,
    pageState: {
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
    },
  };
}

async function handleDriverCommand(command) {
  switch (command?.type) {
    case 'ping':
      return {
        ok: true,
        pageTitle: document.title,
        pageUrl: window.location.href,
      };
    case 'getState':
      return await sendRuntimeMessage({ type: 'getState' });
    case 'executeScript':
      if (command.target === 'background') {
        return await sendRuntimeMessage({
          type: 'executeScript',
          url: command.url,
          expression: command.expression,
        });
      }
      try {
        return {
          ok: true,
          result: globalThis.eval(command.expression),
        };
      } catch (error) {
        return {
          ok: false,
          error: error?.message || String(error),
        };
      }
    case 'captureVisibleTab':
      return await sendRuntimeMessage({ type: 'captureVisibleTab' });
    case 'createBackgroundTab':
      return await sendRuntimeMessage({
        type: 'createBackgroundTab',
        url: command.url,
      });
    case 'runInteractionTest':
      if (command.target === 'background') {
        return await sendRuntimeMessage({
          type: 'runInteractionTest',
          url: command.url,
        });
      }
      return await runInteractionTest();
    case 'runNetworkTest':
      if (command.target === 'background') {
        return await sendRuntimeMessage({
          type: 'runNetworkTest',
          url: command.url,
        });
      }
      return await runNetworkTest();
    case 'clearNetworkLogs':
      return await sendRuntimeMessage({ type: 'clearNetworkLogs' });
    default:
      return {
        ok: false,
        error: `Unknown driver command: ${String(command?.type)}`,
      };
  }
}

window.addEventListener(NETWORK_EVENT, event => {
  void sendRuntimeMessage({
    type: 'networkLog',
    entry: event.detail,
  });
});

window.addEventListener('message', event => {
  const detail = event?.data;
  if (event.source !== window || detail?.source !== DRIVER_COMMAND_SOURCE) {
    return;
  }
  if (detail?.type === 'driver-ready-check') {
    postDriverMessage({ ready: true, type: 'driver-ready' });
    return;
  }
  const requestId = detail?.requestId || `req_${Date.now()}`;
  const requestType = typeof detail?.type === 'string' ? detail.type : null;
  void handleDriverCommand(detail || {})
    .then(result => {
      postDriverMessage({
        requestId,
        requestType,
        result,
      });
    })
    .catch(error => {
      postDriverMessage({
        requestId,
        requestType,
        result: {
          ok: false,
          error: error?.message || String(error),
        },
      });
    });
});

extensionApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type;

  const action = (async () => {
    switch (type) {
      case 'ping':
        return { ok: true };
      case 'runInteractionTest':
        return await runInteractionTest();
      case 'runNetworkTest':
        return await runNetworkTest();
      default:
        return { ok: false, error: `Unknown content-script action: ${String(type)}` };
    }
  })();

  action
    .then(result => sendResponse(result))
    .catch(error => {
      sendResponse({ ok: false, error: error?.message || String(error) });
    });

  return true;
});

injectBridge();
postDriverMessage({ ready: true, type: 'driver-ready' });
