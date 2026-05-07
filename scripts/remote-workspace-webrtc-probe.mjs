import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const targetUrl = process.env.TARGET_URL;
const persistentContextDir = process.env.PERSISTENT_CONTEXT_DIR?.trim() || '';
const keepOpen = process.env.KEEP_OPEN === '1';
const headed = process.env.HEADLESS === '0';
const verificationEmail = process.env.VERIFICATION_EMAIL?.trim() || '';
const verificationCode = process.env.VERIFICATION_CODE?.trim() || '';
const chromeExecutablePath = process.env.CHROME_EXECUTABLE_PATH?.trim() || '';

const browserLaunchOptions = {
  headless: !headed,
  viewport: { width: 1600, height: 1000 },
  args: ['--use-fake-ui-for-media-stream'],
  ...(chromeExecutablePath ? { executablePath: chromeExecutablePath } : {}),
};

if (!targetUrl) {
  console.error('TARGET_URL is required');
  process.exit(1);
}

let browser = null;
let context;

if (persistentContextDir) {
  fs.mkdirSync(path.resolve(persistentContextDir), { recursive: true });
  context = await chromium.launchPersistentContext(
    path.resolve(persistentContextDir),
    browserLaunchOptions
  );
} else {
  browser = await chromium.launch({
    headless: !headed,
    args: ['--use-fake-ui-for-media-stream'],
    ...(chromeExecutablePath ? { executablePath: chromeExecutablePath } : {}),
  });
  context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
  });
}

const page = context.pages()[0] ?? (await context.newPage());
const postInteractionRequests = [];
let collectPostInteractionRequests = false;
let finished = false;

const shutdown = async code => {
  if (finished) return;
  finished = true;
  try {
    if (!keepOpen) {
      await context.close();
      if (browser) {
        await browser.close();
      }
    }
  } catch {}
  process.exit(code);
};

const hardTimeout = setTimeout(() => {
  console.error('PROBE_TIMEOUT');
  void shutdown(124);
}, 90000);

page.on('console', msg => {
  const text = msg.text();
  if (
    text.includes('WebRTCLiveStreamWindow') ||
    text.includes('Failed to start desktop stream') ||
    text.includes('Desktop stream did not start')
  ) {
    console.log(`[console:${msg.type()}] ${text}`);
  }
});

page.on('pageerror', err => {
  console.log(`[pageerror] ${err.stack || err.message}`);
});

page.on('response', response => {
  const url = response.url();
  if (
    collectPostInteractionRequests &&
    (url.includes('/tools/execute') ||
      url.includes('/chats/stream') ||
      url.includes('/live-streams/desktop/start'))
  ) {
    postInteractionRequests.push({ status: response.status(), url });
  }
  if (
    response.status() >= 400 ||
    url.includes('/remote-desktop/webrtc/sessions/') ||
    url.includes('/live-streams/desktop/start')
  ) {
    console.log(`[response] ${response.status()} ${url}`);
  }
});

const parsedTargetUrl = new URL(targetUrl);
const buildWorkspaceAuthApiUrl = () => {
  const url = new URL('/remote-access/api/chats/auth', parsedTargetUrl.origin);
  const workspaceId = parsedTargetUrl.searchParams.get('workspaceId')?.trim();
  const deviceId = parsedTargetUrl.searchParams.get('deviceId')?.trim();
  if (workspaceId) {
    url.searchParams.set('workspaceId', workspaceId);
  }
  if (deviceId) {
    url.searchParams.set('deviceId', deviceId);
  }
  return url.toString();
};

const workspaceAuthApiUrl = buildWorkspaceAuthApiUrl();

const parseSetCookieHeader = (headerValue, originUrl) => {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }
  const parts = headerValue.split(';').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  const [nameValue, ...attributes] = parts;
  const separatorIndex = nameValue.indexOf('=');
  if (separatorIndex <= 0) {
    return null;
  }
  const name = nameValue.slice(0, separatorIndex).trim();
  const value = nameValue.slice(separatorIndex + 1).trim();
  if (!name) {
    return null;
  }
  const url = new URL(originUrl);
  const cookie = {
    name,
    value,
    domain: url.hostname,
    path: '/',
    httpOnly: false,
    secure: url.protocol === 'https:',
  };
  for (const attribute of attributes) {
    const [rawKey, ...rawValueParts] = attribute.split('=');
    const key = rawKey.trim().toLowerCase();
    const attributeValue = rawValueParts.join('=').trim();
    if (key === 'domain' && attributeValue) {
      cookie.domain = attributeValue.startsWith('.') ? attributeValue : `.${attributeValue}`;
    } else if (key === 'path' && attributeValue) {
      cookie.path = attributeValue;
    } else if (key === 'httponly') {
      cookie.httpOnly = true;
    } else if (key === 'secure') {
      cookie.secure = true;
    }
  }
  return cookie;
};

const waitForEmailVerificationUi = async () => {
  await page.waitForFunction(() => document.body.innerText.includes('Email Verification'), {
    timeout: 30000,
  });
};

const findFirstVisible = async locators => {
  for (const locator of locators) {
    if ((await locator.count()) > 0 && (await locator.first().isVisible().catch(() => false))) {
      return locator.first();
    }
  }
  return null;
};

const requestCodeThroughUi = async email => {
  await waitForEmailVerificationUi();
  const emailInput = await findFirstVisible([
    page.getByLabel('Email', { exact: true }),
    page.getByPlaceholder(/email/i),
    page.locator('input[type="email"]'),
    page.locator('input').filter({ has: page.locator('..') }),
  ]);
  if (!emailInput) {
    throw new Error('Email input not found');
  }
  await emailInput.fill(email);
  const sendCodeButton = await findFirstVisible([
    page.getByRole('button', { name: /send code/i }),
    page.getByText(/send code/i),
  ]);
  if (!sendCodeButton) {
    throw new Error('Send Code button not found');
  }
  await Promise.all([
    page.waitForResponse(
      response => response.url().includes('/remote-access/api/chats/auth') && response.request().method() === 'POST',
      { timeout: 30000 }
    ).catch(() => null),
    sendCodeButton.click(),
  ]);
};

const verifyCodeThroughUi = async code => {
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('Verify') ||
      document.body.innerText.includes('verification code') ||
      document.body.innerText.includes('six-digit'),
    { timeout: 30000 }
  );

  const codeInput = await findFirstVisible([
    page.locator('input[inputmode="numeric"]'),
    page.locator('input[autocomplete="one-time-code"]'),
    page.getByLabel(/code/i),
    page.getByPlaceholder(/code/i),
  ]);
  if (!codeInput) {
    throw new Error('Verification code input not found');
  }
  await codeInput.fill(code);

  const verifyButton = await findFirstVisible([
    page.getByRole('button', { name: /verify/i }),
    page.getByText(/verify and connect/i),
    page.getByText(/^verify$/i),
  ]);
  if (!verifyButton) {
    throw new Error('Verify button not found');
  }

  await Promise.all([
    page.waitForResponse(
      response => response.url().includes('/remote-access/api/chats/auth') && response.request().method() === 'POST',
      { timeout: 30000 }
    ).catch(() => null),
    verifyButton.click(),
  ]);
};

await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(8000);

const pageText = await page.evaluate(() => document.body.innerText);
if (pageText.includes('Email Verification')) {
  if (verificationEmail && !verificationCode) {
    await requestCodeThroughUi(verificationEmail);
    console.log(`[auth] request-code ui ${workspaceAuthApiUrl}`);
    await page.waitForTimeout(1000);
  }

  if (verificationCode) {
    if (verificationEmail) {
      const emailInput = await findFirstVisible([
        page.getByLabel('Email', { exact: true }),
        page.getByPlaceholder(/email/i),
        page.locator('input[type="email"]'),
      ]);
      if (emailInput) {
        await emailInput.fill(verificationEmail);
      }
    }
    const hasVerificationInput = await page.evaluate(() =>
      Boolean(
        document.querySelector('input[autocomplete="one-time-code"]') ||
          document.querySelector('input[inputmode="numeric"]')
      )
    );
    if (!hasVerificationInput) {
      if (!verificationEmail) {
        throw new Error('VERIFICATION_EMAIL is required when verification UI is not already open');
      }
      await requestCodeThroughUi(verificationEmail);
      await page.waitForTimeout(1000);
    }
    await verifyCodeThroughUi(verificationCode);
    console.log(`[auth] verify-code ui ${workspaceAuthApiUrl}`);
    await page.waitForTimeout(6000);
  }
}

const video = page.getByTestId('webrtc-live-stream-video');
const surface = page.getByTestId('webrtc-live-stream-surface');
const container = page.getByTestId('webrtc-live-stream-interactive-container');
const appSurface = page.locator('[role="application"]').first();
const image = page.locator('[role="application"] img').first();

const state = await page.evaluate(() => {
  const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
  const surface = document.querySelector('[data-testid="webrtc-live-stream-surface"]');
  const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
  return {
    title: document.title,
    videoExists: Boolean(video),
    surfaceExists: Boolean(surface),
    containerExists: Boolean(container),
    activeElement: document.activeElement?.tagName ?? null,
    text: document.body.innerText.slice(0, 4000),
  };
});

console.log(JSON.stringify({ phase: 'initial-state', state }, null, 2));

if (await video.count()) {
  await video.waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(5000);
}

const interactiveTarget =
  (await container.count()) > 0
    ? container
    : (await surface.count()) > 0
      ? surface
      : (await appSurface.count()) > 0
        ? appSurface
        : (await image.count()) > 0
          ? image
          : null;

if (interactiveTarget) {
  collectPostInteractionRequests = true;
  await interactiveTarget.waitFor({ state: 'visible', timeout: 30000 });
  const box = await interactiveTarget.boundingBox();
  if (box) {
    const clickX = Math.round(box.x + Math.min(200, Math.max(40, box.width * 0.35)));
    const clickY = Math.round(box.y + Math.min(200, Math.max(40, box.height * 0.35)));
    await page.mouse.move(clickX, clickY, { steps: 4 });
    await page.waitForTimeout(400);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.up();
  }
  await page.waitForTimeout(1000);
  await page.keyboard.press('Tab').catch(() => {});
  await page.waitForTimeout(300);
  await page.keyboard.type('playwright typed text');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(3000);
  collectPostInteractionRequests = false;
}

if (await surface.count()) {
  const surfaceBox = await surface.boundingBox();
  if (surfaceBox) {
    await page.mouse.move(
      Math.round(surfaceBox.x + Math.min(300, Math.max(60, surfaceBox.width * 0.45))),
      Math.round(surfaceBox.y + Math.min(250, Math.max(60, surfaceBox.height * 0.45))),
      { steps: 3 }
    );
    await page.waitForTimeout(300);
  }
}

const postInteraction = await page.evaluate(() => {
  const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
  const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
  const pcState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
  return {
    activeElement: document.activeElement?.tagName ?? null,
    videoRect: video
      ? {
          width: video.getBoundingClientRect().width,
          height: video.getBoundingClientRect().height,
        }
      : null,
    containerRect: container
      ? {
          width: container.getBoundingClientRect().width,
          height: container.getBoundingClientRect().height,
        }
      : null,
    videoState: video
      ? {
          readyState: video.readyState,
          paused: video.paused,
          currentTime: video.currentTime,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
        }
      : null,
    pcState,
    text: document.body.innerText.slice(0, 5000),
  };
});

console.log(JSON.stringify({ phase: 'post-interaction', postInteraction }, null, 2));
console.log(JSON.stringify({ phase: 'post-interaction-requests', postInteractionRequests }, null, 2));
clearTimeout(hardTimeout);
await shutdown(0);
