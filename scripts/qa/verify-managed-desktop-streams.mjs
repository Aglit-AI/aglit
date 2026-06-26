#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

const REPO_ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const REGISTRY_PATH = path.join(
  REPO_ROOT,
  'packages/public-api/src/worker/managed-device-registry.json'
);
const DEFAULT_OUTPUT_DIR = path.join(REPO_ROOT, '.deploy-state/managed-desktop-stream-qa');
const EMAIL = (process.env.QA_EMAIL || 'allen@aglit.ai').trim().toLowerCase();
const BASE_URL = (process.env.QA_BASE_URL || 'https://app.aglit.ai').replace(/\/+$/, '');
const OUTPUT_DIR = path.resolve(process.env.QA_OUTPUT_DIR || DEFAULT_OUTPUT_DIR);
const HEADLESS = process.env.QA_HEADLESS !== '0';
const INCLUDE_HOST = process.env.QA_INCLUDE_HOST === '1';
const SKIP_EMAIL_LOGIN = process.env.QA_SKIP_EMAIL_LOGIN === '1';
const DEVICE_FILTER = new Set(
  (process.env.QA_DEVICE_IDS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

const redactUrl = rawUrl => {
  try {
    const url = new URL(rawUrl);
    for (const key of [...url.searchParams.keys()]) {
      if (/token|code|secret|key|session/i.test(key)) {
        url.searchParams.set(key, '[redacted]');
      }
    }
    return url.toString();
  } catch {
    return String(rawUrl);
  }
};

const runWranglerKvGet = (binding, key) => {
  const output = execFileSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    [
      '--filter',
      '@aglit-ai/public-api',
      'exec',
      'wrangler',
      'kv',
      'key',
      'get',
      '--binding',
      binding,
      '--remote',
      key,
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    }
  );
  return output.trim();
};

const parseSetCookie = value => {
  if (!value) {
    return [];
  }
  const rawCookies = String(value).split(/,(?=\s*[^;,=\s]+=[^;,]+)/g);
  return rawCookies.flatMap(raw => {
    const parts = raw.split(';').map(part => part.trim()).filter(Boolean);
    const [nameValue] = parts;
    const separator = nameValue.indexOf('=');
    if (separator <= 0) {
      return [];
    }
    const name = nameValue.slice(0, separator);
    const cookieValue = nameValue.slice(separator + 1);
    return [
      {
        name,
        value: decodeURIComponent(cookieValue),
        domain: 'app.aglit.ai',
        path: '/',
        httpOnly: parts.some(part => /^httponly$/i.test(part)),
        secure: parts.some(part => /^secure$/i.test(part)),
        sameSite: parts.some(part => /^samesite=strict$/i.test(part))
          ? 'Strict'
          : parts.some(part => /^samesite=none$/i.test(part))
            ? 'None'
            : 'Lax',
      },
    ];
  });
};

const requestAuthenticatedCookies = async () => {
  const requestResponse = await fetch(`${BASE_URL}/auth/email/request-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL }),
  });
  if (!requestResponse.ok) {
    throw new Error(`Email code request failed: ${requestResponse.status} ${await requestResponse.text()}`);
  }

  const challengeRaw = runWranglerKvGet('USER_SESSIONS', `email-login:challenge:${EMAIL}`);
  const challenge = JSON.parse(challengeRaw);
  const code = typeof challenge.code === 'string' ? challenge.code.trim() : '';
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Email login challenge did not expose a usable one-time code.');
  }

  const verifyResponse = await fetch(`${BASE_URL}/auth/email/verify-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, code }),
  });
  const bodyText = await verifyResponse.text();
  if (!verifyResponse.ok) {
    throw new Error(`Email code verify failed: ${verifyResponse.status} ${bodyText}`);
  }
  const setCookie = verifyResponse.headers.get('set-cookie') || '';
  const cookies = parseSetCookie(setCookie);
  if (!cookies.some(cookie => cookie.name === 'aglit_session_id')) {
    throw new Error('Email code verify did not return an aglit_session_id cookie.');
  }
  return cookies;
};

const loadTargets = async () => {
  const registry = JSON.parse(await fs.readFile(REGISTRY_PATH, 'utf8'));
  return registry.flatMap(device => {
    if (!device || typeof device !== 'object') {
      return [];
    }
    if (DEVICE_FILTER.size > 0 && !DEVICE_FILTER.has(device.deviceId)) {
      return [];
    }
    if (device.runtimeTarget === 'host' && !INCLUDE_HOST) {
      return [];
    }
    return (Array.isArray(device.workspaces) ? device.workspaces : []).flatMap(workspace => {
      if (!workspace?.workspaceId || !workspace?.slug) {
        return [];
      }
      return [
        {
          deviceId: device.deviceId,
          deviceName: device.deviceName,
          platform: device.platform,
          runtimeTarget: device.runtimeTarget || 'vm',
          workspaceId: workspace.workspaceId,
          workspaceSlug: workspace.slug,
          url: `${BASE_URL}/devices/${encodeURIComponent(device.deviceId)}/workspaces/${encodeURIComponent(
            workspace.workspaceId
          )}/chats`,
        },
      ];
    });
  });
};

const collectVideoStats = async page =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('video')).map((video, index) => {
      const rect = video.getBoundingClientRect();
      return {
        index,
        area: Math.round(rect.width * rect.height),
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        readyState: video.readyState,
        paused: video.paused,
        currentTime: video.currentTime,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        hasSrcObject: Boolean(video.srcObject),
      };
    })
  );

const waitForLiveVideo = async (page, timeoutMs = 60_000) => {
  const startedAt = Date.now();
  let previous = null;
  let latest = [];
  while (Date.now() - startedAt < timeoutMs) {
    latest = await collectVideoStats(page);
    const largest = latest
      .filter(video => video.area > 10_000)
      .sort((left, right) => right.area - left.area)[0];
    if (largest?.hasSrcObject && largest.videoWidth > 0 && largest.videoHeight > 0) {
      if (
        previous &&
        previous.index === largest.index &&
        largest.currentTime > previous.currentTime + 0.1
      ) {
        return { pass: true, before: previous, after: largest, allVideos: latest };
      }
      previous = largest;
    }
    await page.waitForTimeout(1000);
  }
  return { pass: false, before: previous, after: latest[0] || null, allVideos: latest };
};

const maybeClickStartControl = async page => {
  const labels = [
    /^start desktop stream$/i,
    /^start stream$/i,
    /^view desktop$/i,
    /^desktop$/i,
    /^retry$/i,
    /^reconnect$/i,
  ];
  for (const label of labels) {
    const locator = page.getByRole('button', { name: label }).first();
    if ((await locator.count().catch(() => 0)) > 0) {
      await locator.click({ timeout: 2000 }).catch(() => {});
      return true;
    }
  }
  return false;
};

const runTarget = async (context, target, runId) => {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const networkErrors = [];
  const consoleMessages = [];
  page.on('response', async response => {
    const url = response.url();
    if (response.status() >= 400 && (url.includes('/remote-access/') || url.includes('/api/'))) {
      networkErrors.push({
        status: response.status(),
        method: response.request().method(),
        url: redactUrl(url),
      });
    }
  });
  page.on('requestfailed', request => {
    const url = request.url();
    if (url.includes('/remote-access/') || url.includes('/api/')) {
      networkErrors.push({
        method: request.method(),
        url: redactUrl(url),
        error: request.failure()?.errorText || 'request failed',
      });
    }
  });
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      consoleMessages.push({
        type: message.type(),
        text: message.text().slice(0, 1200),
      });
    }
  });

  const safeName = `${target.deviceName}-${target.workspaceSlug}`.replace(/[^a-z0-9._-]+/gi, '-');
  const screenshotPath = path.join(OUTPUT_DIR, `${runId}-${safeName}.png`);
  const result = {
    ...target,
    status: 'Fail',
    screenshotPath,
    video: null,
    networkErrors,
    consoleMessages,
    bodyTextSample: '',
  };

  try {
    await page.goto(`${target.url}?qaDesktopStream=${runId}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await page.waitForTimeout(8000);
    let live = await waitForLiveVideo(page, 35_000);
    if (!live.pass) {
      await maybeClickStartControl(page);
      live = await waitForLiveVideo(page, 45_000);
    }
    result.video = live;
    result.status = live.pass ? 'Pass' : 'Fail';
    result.bodyTextSample = (await page.evaluate(() => document.body?.innerText || '').catch(() => ''))
      .replace(/\s+/g, ' ')
      .slice(0, 1000);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    result.bodyTextSample = (await page.evaluate(() => document.body?.innerText || '').catch(() => ''))
      .replace(/\s+/g, ' ')
      .slice(0, 1000);
  } finally {
    await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});
    await page.close().catch(() => {});
  }
  return result;
};

const main = async () => {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const targets = await loadTargets();
  if (targets.length === 0) {
    throw new Error('No managed desktop targets found.');
  }
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const context = await chromium.launchPersistentContext(path.join(OUTPUT_DIR, 'profile'), {
    headless: HEADLESS,
    viewport: { width: 1440, height: 1000 },
    args: ['--disable-dev-shm-usage', '--use-fake-ui-for-media-stream'],
  });
  if (!SKIP_EMAIL_LOGIN) {
    const cookies = await requestAuthenticatedCookies();
    await context.addCookies(cookies);
  }

  const results = [];
  try {
    for (const target of targets) {
      results.push(await runTarget(context, target, runId));
    }
  } finally {
    await context.close();
  }

  const outputPath = path.join(OUTPUT_DIR, `managed-desktop-streams-${runId}.json`);
  await fs.writeFile(outputPath, JSON.stringify({ runId, baseUrl: BASE_URL, email: EMAIL, results }, null, 2));
  console.log(JSON.stringify({ runId, outputPath, results }, null, 2));
  console.log(
    results
      .map(result => `${result.status}\t${result.deviceName}\t${result.workspaceSlug}`)
      .join('\n')
  );
  if (results.some(result => result.status !== 'Pass')) {
    process.exitCode = 1;
  }
};

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
