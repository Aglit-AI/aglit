#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import sharp from 'sharp';

const DEFAULT_STATE_ROOT = process.env.INIT_CWD || process.cwd();
const DEFAULT_PROFILE = path.join(DEFAULT_STATE_ROOT, '.deploy-state/playwright-live-auth-flow');
const DEFAULT_OUTPUT_DIR = path.join(DEFAULT_STATE_ROOT, '.deploy-state/input-regression');

const parseArgs = () => {
  const args = process.argv.slice(2);
  const result = {
    outputDir: process.env.QA_SCREENSHOT_DIR || DEFAULT_OUTPUT_DIR,
    profileDir: process.env.QA_PROFILE || DEFAULT_PROFILE,
    headless: process.env.QA_HEADLESS !== '0',
    devices: [],
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--output-dir') {
      result.outputDir = args[++index];
    } else if (arg === '--profile-dir') {
      result.profileDir = args[++index];
    } else if (arg === '--headed') {
      result.headless = false;
    } else if (arg === '--url') {
      const value = args[++index];
      const separator = value.indexOf('=');
      if (separator === -1) {
        throw new Error('--url must be formatted as os=url');
      }
      result.devices.push({
        os: value.slice(0, separator),
        url: value.slice(separator + 1),
      });
    }
  }

  for (const [os, url] of [
    ['mac', process.env.QA_MAC_URL],
    ['windows', process.env.QA_WINDOWS_URL],
    ['linux', process.env.QA_LINUX_URL],
  ]) {
    if (url && !result.devices.some((device) => device.os === os)) {
      result.devices.push({ os, url });
    }
  }

  if (result.devices.length === 0) {
    throw new Error('Provide at least one --url os=https://.../desktop or QA_<OS>_URL.');
  }

  return result;
};

const redactUrl = (rawUrl) => {
  try {
    const url = new URL(rawUrl);
    for (const key of [...url.searchParams.keys()]) {
      if (/token|code|secret|key|session/i.test(key)) {
        url.searchParams.set(key, '[redacted]');
      }
    }
    return url.toString();
  } catch {
    return rawUrl.replace(/([?&][^=]*(?:token|code|secret|key|session)[^=]*=)[^&]+/gi, '$1[redacted]');
  }
};

const withProbeParam = (rawUrl, probeId) => {
  const url = new URL(rawUrl);
  url.searchParams.set('qaProbe', probeId);
  url.searchParams.set('debugInputEvents', '1');
  return url.toString();
};

const waitForLiveVideo = async (page, timeoutMs = 45_000) => {
  const start = Date.now();
  let previous = null;
  while (Date.now() - start < timeoutMs) {
    const videos = await page.evaluate(() =>
      Array.from(document.querySelectorAll('video')).map((video, index) => {
        const rect = video.getBoundingClientRect();
        return {
          index,
          area: Math.round(rect.width * rect.height),
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          readyState: video.readyState,
          paused: video.paused,
          currentTime: video.currentTime,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          hasSrcObject: Boolean(video.srcObject),
        };
      })
    );
    const largest = videos
      .filter((video) => video.area > 10_000)
      .sort((a, b) => b.area - a.area)[0];
    if (largest?.hasSrcObject && largest.videoWidth > 0 && largest.videoHeight > 0) {
      if (previous && previous.index === largest.index && largest.currentTime > previous.currentTime + 0.1) {
        return largest;
      }
      previous = largest;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error('Timed out waiting for live WebRTC video with advancing currentTime.');
};

const getLargestVideoBox = async (page) => {
  const boxes = await page.evaluate(() =>
    Array.from(document.querySelectorAll('video')).map((video, index) => {
      const rect = video.getBoundingClientRect();
      const intrinsicWidth = video.videoWidth || rect.width;
      const intrinsicHeight = video.videoHeight || rect.height;
      const renderedAspect = rect.width / rect.height;
      const intrinsicAspect = intrinsicWidth / intrinsicHeight;
      let contentX = rect.x;
      let contentY = rect.y;
      let contentWidth = rect.width;
      let contentHeight = rect.height;
      if (Number.isFinite(renderedAspect) && Number.isFinite(intrinsicAspect) && intrinsicAspect > 0) {
        if (renderedAspect > intrinsicAspect) {
          contentWidth = rect.height * intrinsicAspect;
          contentX = rect.x + (rect.width - contentWidth) / 2;
        } else {
          contentHeight = rect.width / intrinsicAspect;
          contentY = rect.y + (rect.height - contentHeight) / 2;
        }
      }
      return {
        index,
        x: contentX,
        y: contentY,
        width: contentWidth,
        height: contentHeight,
        elementX: rect.x,
        elementY: rect.y,
        elementWidth: rect.width,
        elementHeight: rect.height,
        videoWidth: intrinsicWidth,
        videoHeight: intrinsicHeight,
        area: contentWidth * contentHeight,
      };
    })
  );
  const box = boxes.filter((item) => item.area > 10_000).sort((a, b) => b.area - a.area)[0];
  if (!box) {
    throw new Error('No visible stream video found.');
  }
  return box;
};

const diffImages = async (beforePath, afterPath) => {
  const before = sharp(beforePath).removeAlpha().raw();
  const after = sharp(afterPath).removeAlpha().raw();
  const beforeMeta = await before.metadata();
  const afterMeta = await after.metadata();
  if (beforeMeta.width !== afterMeta.width || beforeMeta.height !== afterMeta.height) {
    return { comparable: false, changedPixels: null, changedPercent: null };
  }
  const beforeBuffer = await before.toBuffer();
  const afterBuffer = await after.toBuffer();
  let changedPixels = 0;
  for (let index = 0; index < beforeBuffer.length; index += 3) {
    const delta =
      Math.abs(beforeBuffer[index] - afterBuffer[index]) +
      Math.abs(beforeBuffer[index + 1] - afterBuffer[index + 1]) +
      Math.abs(beforeBuffer[index + 2] - afterBuffer[index + 2]);
    if (delta > 60) {
      changedPixels += 1;
    }
  }
  const totalPixels = beforeBuffer.length / 3;
  return {
    comparable: true,
    changedPixels,
    changedPercent: Number(((changedPixels / totalPixels) * 100).toFixed(3)),
  };
};

const relevantInputLog = (entry, action) => {
  const structuredAction = entry.values?.find(
    (value) => value && typeof value === 'object' && typeof value.action === 'string'
  )?.action;
  if (structuredAction) {
    return structuredAction === action;
  }
  const text = entry.text || '';
  return text.includes('WebRTC direct input dispatched') && text.includes(`action: ${action}`);
};

const hasAction = (entries, action) => entries.some((entry) => relevantInputLog(entry, action));

const featureStatus = (passed, reason = '') => ({
  result: passed ? 'Pass' : 'Fail',
  reason,
});

const runDeviceProbe = async ({ context, os, url, outputDir, probeId }) => {
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const consoleEntries = [];
  const networkErrors = [];
  page.on('console', async (message) => {
    const values = [];
    for (const arg of message.args()) {
      try {
        values.push(await arg.jsonValue());
      } catch {
        values.push(undefined);
      }
    }
    consoleEntries.push({
      time: Date.now(),
      type: message.type(),
      text: message.text(),
      values,
    });
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      networkErrors.push({
        status: response.status(),
        url: redactUrl(response.url()),
      });
    }
  });

  const startedAt = Date.now();
  await page.goto(withProbeParam(url, `${probeId}-${os}`), { waitUntil: 'domcontentloaded' });
  const liveBefore = await waitForLiveVideo(page);
  const box = await getLargestVideoBox(page);
  const marker = `qa-${os}-${Date.now().toString(36)}`;
  const beforePath = path.join(outputDir, `${os}-stream-input-${probeId}-before.png`);
  const afterClickTypePath = path.join(outputDir, `${os}-stream-input-${probeId}-after-click-type.png`);
  const beforeScrollPath = path.join(outputDir, `${os}-stream-input-${probeId}-before-scroll.png`);
  const afterScrollPath = path.join(outputDir, `${os}-stream-input-${probeId}-after-scroll.png`);
  const beforeDragPath = path.join(outputDir, `${os}-stream-input-${probeId}-before-drag.png`);
  const duringDragPath = path.join(outputDir, `${os}-stream-input-${probeId}-during-drag-before-release.png`);
  const afterDragPath = path.join(outputDir, `${os}-stream-input-${probeId}-after-drag.png`);

  await page.screenshot({ path: beforePath, fullPage: true });

  const clickX = box.x + box.width * 0.5;
  const clickY = box.y + box.height * 0.5;
  const clickLogStart = consoleEntries.length;
  await page.mouse.click(clickX, clickY);
  await page.waitForTimeout(500);
  const clickLogs = consoleEntries.slice(clickLogStart);
  const typeLogStart = consoleEntries.length;
  await page.keyboard.type(marker);
  await page.waitForTimeout(1_500);
  const typeLogs = consoleEntries.slice(typeLogStart);
  await page.screenshot({ path: afterClickTypePath, fullPage: true });

  await page.screenshot({ path: beforeScrollPath, fullPage: true });
  const scrollLogStart = consoleEntries.length;
  await page.mouse.wheel(0, 520);
  await page.waitForTimeout(1_000);
  const scrollLogs = consoleEntries.slice(scrollLogStart);
  await page.screenshot({ path: afterScrollPath, fullPage: true });

  await page.screenshot({ path: beforeDragPath, fullPage: true });
  const dragStartX = box.x + box.width * 0.38;
  const dragStartY = box.y + box.height * 0.08;
  const dragEndX = box.x + box.width * 0.65;
  const dragEndY = box.y + box.height * 0.2;
  const dragLogStart = consoleEntries.length;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragEndX, dragEndY, { steps: 24 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: duringDragPath, fullPage: true });
  const dragLogsBeforeRelease = consoleEntries.slice(dragLogStart);
  await page.mouse.up();
  await page.waitForTimeout(2_000);
  const dragLogsAfterRelease = consoleEntries.slice(dragLogStart);
  await page.screenshot({ path: afterDragPath, fullPage: true });

  const liveAfter = await waitForLiveVideo(page, 15_000);
  const logsAfterStart = consoleEntries.filter((entry) => entry.time >= startedAt);
  const clickDispatched =
    hasAction(clickLogs, 'click') || (hasAction(clickLogs, 'mouseDown') && hasAction(clickLogs, 'mouseUp'));
  const typeDispatched = hasAction(typeLogs, 'type');
  const scrollDispatched = hasAction(scrollLogs, 'scroll');
  const mouseDownDispatched = hasAction(dragLogsBeforeRelease, 'mouseDown');
  const mouseDragDispatchedBeforeRelease = hasAction(dragLogsBeforeRelease, 'mouseDrag');
  const mouseUpDispatched = hasAction(dragLogsAfterRelease, 'mouseUp');
  const legacyDragDispatched = hasAction(dragLogsAfterRelease, 'drag');
  const dragDispatched =
    mouseDownDispatched && mouseDragDispatchedBeforeRelease && mouseUpDispatched && !legacyDragDispatched;
  const scrollVisualDiff = await diffImages(beforeScrollPath, afterScrollPath);
  const dragDuringVisualDiff = await diffImages(beforeDragPath, duringDragPath);
  const dragAfterVisualDiff = await diffImages(beforeDragPath, afterDragPath);
  const livePass =
    liveBefore.hasSrcObject &&
    liveAfter.hasSrcObject &&
    liveBefore.videoWidth > 0 &&
    liveBefore.videoHeight > 0 &&
    liveAfter.currentTime > liveBefore.currentTime;
  const features = {
    webrtc: featureStatus(
      livePass,
      livePass
        ? `srcObject=true, decoded=${liveBefore.videoWidth}x${liveBefore.videoHeight}, currentTime advanced ${liveBefore.currentTime.toFixed(2)} -> ${liveAfter.currentTime.toFixed(2)}`
        : 'WebRTC srcObject/dimensions/currentTime check failed'
    ),
    click: featureStatus(
      clickDispatched,
      clickDispatched ? 'Click dispatched through WebRTC input channel' : 'No click or mouseDown/mouseUp dispatch observed for click step'
    ),
    type: featureStatus(
      typeDispatched,
      typeDispatched ? `Typed marker ${marker}` : 'No type dispatch observed'
    ),
    scroll: featureStatus(
      scrollDispatched,
      scrollDispatched
        ? `Scroll dispatched; visual diff ${scrollVisualDiff.changedPercent ?? 'n/a'}%`
        : 'No scroll dispatch observed'
    ),
    midDragBeforeRelease: featureStatus(
      mouseDownDispatched && mouseDragDispatchedBeforeRelease && !hasAction(dragLogsBeforeRelease, 'mouseUp'),
      mouseDownDispatched && mouseDragDispatchedBeforeRelease
        ? `mouseDrag observed before mouseUp; mid-drag visual diff ${dragDuringVisualDiff.changedPercent ?? 'n/a'}%`
        : 'mouseDrag was not observed before mouseUp'
    ),
    dragRelease: featureStatus(
      dragDispatched,
      dragDispatched
        ? `mouseDown/mouseDrag/mouseUp streamed; after-release visual diff ${dragAfterVisualDiff.changedPercent ?? 'n/a'}%`
        : legacyDragDispatched
          ? 'Fell back to legacy release-time drag action'
          : 'Missing mouseDown/mouseDrag/mouseUp sequence'
    ),
  };

  await page.close();

  return {
    os,
    url: redactUrl(url),
    status: Object.values(features).every((feature) => feature.result === 'Pass') ? 'Pass' : 'Fail',
    features,
    liveBefore,
    liveAfter,
    input: {
      marker,
      clickDispatched,
      typeDispatched,
      scrollDispatched,
      dragDispatched,
      mouseDownDispatched,
      mouseDragDispatchedBeforeRelease,
      mouseUpDispatched,
      legacyDragDispatched,
      dragCoordinates: {
        from: { x: Math.round(dragStartX), y: Math.round(dragStartY) },
        to: { x: Math.round(dragEndX), y: Math.round(dragEndY) },
      },
      scrollVisualDiff,
      dragDuringVisualDiff,
      dragAfterVisualDiff,
    },
    screenshots: {
      before: beforePath,
      afterClickType: afterClickTypePath,
      beforeScroll: beforeScrollPath,
      afterScroll: afterScrollPath,
      beforeDrag: beforeDragPath,
      duringDrag: duringDragPath,
      afterDrag: afterDragPath,
    },
    networkErrors,
    matchingConsoleLogs: consoleEntries
      .filter((entry) => entry.text.includes('VisualStreamInteraction'))
      .slice(-20),
  };
};

const main = async () => {
  const args = parseArgs();
  await fs.mkdir(args.outputDir, { recursive: true });
  const probeId = Date.now().toString();
  const context = await chromium.launchPersistentContext(args.profileDir, {
    headless: args.headless,
    viewport: { width: 1440, height: 1000 },
    args: ['--disable-dev-shm-usage'],
  });

  const results = [];
  try {
    for (const device of args.devices) {
      try {
        results.push(
          await runDeviceProbe({
            context,
            os: device.os,
            url: device.url,
            outputDir: args.outputDir,
            probeId,
          })
        );
      } catch (error) {
        results.push({
          os: device.os,
          url: redactUrl(device.url),
          status: 'Fail',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    await context.close();
  }

  const outputPath = path.join(args.outputDir, `managed-web-stream-input-probe-${probeId}.json`);
  await fs.writeFile(outputPath, JSON.stringify({ probeId, results }, null, 2));
  console.log(JSON.stringify({ probeId, outputPath, results }, null, 2));
  if (results.some((result) => result.status !== 'Pass')) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
