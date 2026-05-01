import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const targetUrl = process.env.TARGET_URL;
const persistentContextDir = process.env.PERSISTENT_CONTEXT_DIR?.trim() || '';
const keepOpen = process.env.KEEP_OPEN === '1';
const headed = process.env.HEADLESS === '0';
const verificationEmail = process.env.VERIFICATION_EMAIL?.trim() || '';
const verificationCode = process.env.VERIFICATION_CODE?.trim() || '';

if (!targetUrl) {
  console.error('TARGET_URL is required');
  process.exit(1);
}

let browser = null;
let context;

if (persistentContextDir) {
  fs.mkdirSync(path.resolve(persistentContextDir), { recursive: true });
  context = await chromium.launchPersistentContext(path.resolve(persistentContextDir), {
    headless: !headed,
    viewport: { width: 1600, height: 1000 },
    args: ['--use-fake-ui-for-media-stream'],
  });
} else {
  browser = await chromium.launch({
    headless: !headed,
    args: ['--use-fake-ui-for-media-stream'],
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
  const url = new URL('/remote-access/workspaces/api/chats/auth', parsedTargetUrl.origin);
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

if (verificationEmail && !verificationCode) {
  const requestResponse = await context.request.post(workspaceAuthApiUrl, {
    data: {
      email: verificationEmail,
      requestCode: true,
    },
  });
  console.log(`[auth] request-code ${requestResponse.status()} ${workspaceAuthApiUrl}`);
}

if (verificationEmail && verificationCode) {
  const verifyResponse = await context.request.post(workspaceAuthApiUrl, {
    data: {
      email: verificationEmail,
      code: verificationCode,
    },
  });
  console.log(`[auth] verify-code ${verifyResponse.status()} ${workspaceAuthApiUrl}`);
  if (!verifyResponse.ok()) {
    let bodyText = '';
    try {
      bodyText = await verifyResponse.text();
    } catch {}
    console.error(`[auth] verify-code body ${bodyText}`);
  }
}

await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(8000);

const pageText = await page.evaluate(() => document.body.innerText);
if (pageText.includes('Email Verification')) {
  if (verificationEmail) {
    const emailInput = page.locator('input[type="email"]').first();
    if ((await emailInput.count()) > 0) {
      await emailInput.fill(verificationEmail);
      const sendCodeButton = page.getByRole('button', { name: /send code|resend code/i }).first();
      if ((await sendCodeButton.count()) > 0) {
        await sendCodeButton.click();
        await page
          .locator('input[placeholder="123456"], input[inputmode="numeric"]')
          .first()
          .waitFor({ state: 'visible', timeout: 15000 })
          .catch(() => {});
        await page.waitForTimeout(500);
      }
    }
  }

  if (verificationCode) {
    const codeInput = page.locator('input[placeholder="123456"], input[inputmode="numeric"]').first();
    if ((await codeInput.count()) > 0) {
      await codeInput.fill(verificationCode);
      const verifyButton = page.getByRole('button', { name: /verify & access/i }).first();
      if ((await verifyButton.count()) > 0) {
        await verifyButton.click();
        await page.waitForTimeout(6000);
      }
    }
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
