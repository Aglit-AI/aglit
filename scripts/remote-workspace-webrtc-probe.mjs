import { chromium } from 'playwright';

const targetUrl = process.env.TARGET_URL;

if (!targetUrl) {
  console.error('TARGET_URL is required');
  process.exit(1);
}

const browser = await chromium.launch({
  headless: true,
  args: ['--use-fake-ui-for-media-stream'],
});

const context = await browser.newContext({
  viewport: { width: 1600, height: 1000 },
});

const page = await context.newPage();
const postInteractionRequests = [];
let collectPostInteractionRequests = false;
let finished = false;

const shutdown = async code => {
  if (finished) return;
  finished = true;
  try {
    await browser.close();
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

await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(8000);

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
