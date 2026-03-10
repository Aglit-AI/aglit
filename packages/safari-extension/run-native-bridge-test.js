#!/usr/bin/env node

const DEFAULT_SERVER_PORT = process.env.SERVER_PORT || process.env.PORT || '49117';
const API_BASE_URL = process.env.AGLIT_API_URL || `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
const TARGET_URL = process.env.AGLIT_SAFARI_TEST_URL || 'https://www.yelp.com/';

async function request(path, body) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    throw new Error(`Invalid JSON from ${path}: ${text}`);
  }

  if (!response.ok) {
    throw new Error(`${path} failed (${response.status}): ${JSON.stringify(payload)}`);
  }

  return payload;
}

async function enqueue(type, payload = {}, timeoutMs = 20_000) {
  return await request('/system/safari-extension/bridge/enqueue', {
    type,
    payload,
    timeoutMs,
  });
}

async function main() {
  const results = {
    startedAt: new Date().toISOString(),
    apiBaseUrl: API_BASE_URL,
    targetUrl: TARGET_URL,
  };

  results.statusBefore = await request('/system/safari-extension/bridge/status');

  async function runStep(name, type, payload, timeoutMs) {
    results[name] = await enqueue(type, payload, timeoutMs);
    results[`${name}Status`] = await request('/system/safari-extension/bridge/status');
  }

  await runStep('ping', 'ping', {}, 8_000);
  await runStep(
    'openTab',
    'openTab',
    {
      url: TARGET_URL,
      active: false,
    },
    30_000
  );
  await runStep(
    'executeScript',
    'executeScript',
    {
      url: TARGET_URL,
      expression:
        '({ title: document.title, href: location.href, readyState: document.readyState, hasFocus: document.hasFocus(), visibilityState: document.visibilityState })',
    },
    30_000
  );
  await runStep('captureVisibleTab', 'captureVisibleTab', {}, 15_000);
  results.statusAfter = await request('/system/safari-extension/bridge/status');
  results.completedAt = new Date().toISOString();

  console.log(JSON.stringify(results, null, 2));
}

main().catch(error => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
