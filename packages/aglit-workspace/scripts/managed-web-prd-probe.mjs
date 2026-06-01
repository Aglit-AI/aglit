import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const workspaceId = process.env.QA_WORKSPACE_ID || '5c380cb04542b8c3a1d56ae108cd7c7d';
const baseUrl = process.env.QA_BASE_URL || 'https://aglit.aglit.ai';
const screenshotDir =
  process.env.QA_SCREENSHOT_DIR || 'docs/remote-access/screenshots/managed-web-prd-probe';
const outputPath =
  process.env.QA_OUTPUT_JSON || `.deploy-state/managed-web-prd-probe-${Date.now()}.json`;
const htmlReportPath =
  process.env.QA_OUTPUT_HTML || path.join('docs/remote-access', `canary-report-managed-web-${Date.now()}.html`);
const headless = process.env.HEADLESS !== '0';
const only = (process.env.QA_ONLY || '')
  .split(',')
  .map(value => value.trim().toLowerCase())
  .filter(Boolean);

const defaultTargets = [
  {
    os: 'macOS',
    deviceName: 'Demo Mac',
    deviceId: '6ff440cb793a8849',
    profile: '.deploy-state/playwright-live-auth-flow-mac',
  },
  {
    os: 'Windows',
    deviceName: 'Demo Windows',
    deviceId: '7ff0961a4b103a28',
    profile: '.deploy-state/playwright-live-auth-flow-win',
  },
  {
    os: 'Linux',
    deviceName: 'Demo Linux',
    deviceId: '17c125cde5b5f413',
    profile: '.deploy-state/playwright-linux-prod-login-inspect-code',
  },
];

const targets = defaultTargets.filter(target => {
  if (!only.length) return true;
  return only.includes(target.os.toLowerCase()) || only.includes(target.deviceName.toLowerCase());
});

fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.mkdirSync(path.dirname(htmlReportPath), { recursive: true });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const acquireProfileLock = async profilePath => {
  const lockDir = `${path.resolve(profilePath)}.lock`;
  const staleAfterMs = Number(process.env.QA_PROFILE_LOCK_STALE_MS || 30 * 60 * 1000);
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });

  while (true) {
    try {
      fs.mkdirSync(lockDir);
      fs.writeFileSync(
        path.join(lockDir, 'owner.json'),
        JSON.stringify(
          {
            pid: process.pid,
            createdAt: new Date().toISOString(),
            script: path.basename(process.argv[1] || 'managed-web-prd-probe.mjs'),
          },
          null,
          2
        )
      );
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        fs.rmSync(lockDir, { recursive: true, force: true });
      };
      process.once('exit', release);
      process.once('SIGINT', () => {
        release();
        process.exit(130);
      });
      process.once('SIGTERM', () => {
        release();
        process.exit(143);
      });
      return release;
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        throw error;
      }
      let stale = false;
      try {
        const stat = fs.statSync(lockDir);
        stale = Date.now() - stat.mtimeMs > staleAfterMs;
      } catch {
        stale = true;
      }
      if (stale) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      await sleep(1000);
    }
  }
};

const escapeHtml = value =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const redactReportText = value => {
  let text = String(value ?? '');
  text = text
    .replace(/\/devices\/[^/?#\s"'<>]+/g, '/devices/<deviceId>')
    .replace(/\/workspaces\/[^/?#\s"'<>]+/g, '/workspaces/<workspaceId>')
    .replace(/([?&](?:workspaceId|deviceId|agentId|clientInstanceId)=)[^&#\s"'<>]*/g, '$1<redacted>');
  for (const target of defaultTargets) {
    text = text.replace(new RegExp(escapeRegExp(target.deviceId), 'g'), '<deviceId>');
  }
  if (workspaceId) {
    text = text.replace(new RegExp(escapeRegExp(workspaceId), 'g'), '<workspaceId>');
  }
  return text.slice(0, 500);
};

const reportHtml = value => escapeHtml(redactReportText(value));

const screenshotSrcForReport = screenshotPath => {
  if (!screenshotPath) return '';
  return path
    .relative(path.dirname(htmlReportPath), screenshotPath)
    .split(path.sep)
    .join('/');
};

const summarizeErrors = errors => {
  if (!Array.isArray(errors) || errors.length === 0) {
    return 'None observed';
  }
  return errors
    .slice(0, 6)
    .map(error => reportHtml(error))
    .join('<br>');
};

const renderInlineProof = screenshotPath => {
  if (!screenshotPath) {
    return '<span class="muted">No screenshot captured</span>';
  }
  const src = screenshotSrcForReport(screenshotPath);
  return `<figure><img src="${escapeHtml(src)}" alt="QA screenshot"><figcaption>${escapeHtml(
    redactReportText(screenshotPath)
  )}</figcaption></figure>`;
};

const statusClass = status =>
  String(status || 'Not verified')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');

const webFeatureRowsForResult = result => {
  const webRtcActual =
    result.webRtc?.status === 'Pass'
      ? `WebRTC connected with ${result.webRtc.after?.videoWidth ?? '?'}x${
          result.webRtc.after?.videoHeight ?? '?'
        } video, currentTime ${result.webRtc.before?.currentTime ?? '?'} -> ${
          result.webRtc.after?.currentTime ?? '?'
        }, decoded frames ${result.webRtc.before?.decodedFrames ?? '?'} -> ${
          result.webRtc.after?.decodedFrames ?? '?'
        }.`
      : result.webRtc?.error
        ? result.webRtc.error
        : `WebRTC did not produce advancing non-black video. Latest frame stats: ${JSON.stringify(
            result.webRtc?.after?.frameStats ?? null
          )}.`;
  const chatActual =
    result.optimisticChat?.status === 'Pass'
      ? 'Sent user text appeared immediately and Loading conversation was not visible.'
      : result.optimisticChat?.error
        ? result.optimisticChat.error
        : `Sent user text visible=${Boolean(
            result.optimisticChat?.visibleImmediately
          )}; Loading conversation visible=${Boolean(result.optimisticChat?.loadingConversationVisible)}.`;
  return [
    {
      feature: 'Desktop/app stream',
      expected:
        'WebRTC video has srcObject, non-zero decoded dimensions, advancing time/frames, non-black pixels, and no disconnect.',
      actual: webRtcActual,
      proof:
        result.screenshots?.desktopAfter ??
        result.screenshots?.desktopFailure ??
        result.screenshots?.desktopInitial,
      status: result.webRtc?.status ?? 'Not verified',
    },
    {
      feature: 'Chat response/streaming',
      expected:
        'User turn appears immediately after send with no loading loop, duplicate message, remount, or flicker.',
      actual: chatActual,
      proof: result.screenshots?.chatAfterSend ?? result.screenshots?.chatFailure,
      status: result.optimisticChat?.status ?? 'Not verified',
    },
    {
      feature: 'Device selector (Sev 0)',
      expected:
        'Selector lists Demo Mac, Demo Windows, and Demo Linux for the signed-in user/workspace.',
      actual: 'Not covered by this lightweight probe.',
      proof: null,
      status: 'Not verified',
    },
    {
      feature: 'Terminal stream',
      expected: 'Terminal opens, accepts pwd/date, shows output, and remains interactive.',
      actual: 'Not covered by this lightweight probe.',
      proof: null,
      status: 'Not verified',
    },
    {
      feature: 'Tool approvals',
      expected:
        'Approval cards render backend metadata and approve/deny completes without clipped controls.',
      actual: 'Not covered by this lightweight probe.',
      proof: null,
      status: 'Not verified',
    },
    {
      feature: 'Recent chats',
      expected:
        'Authenticated recent chats render after cold load/refresh and owner email filtering does not hide valid chats.',
      actual: 'Not covered by this lightweight probe.',
      proof: null,
      status: 'Not verified',
    },
  ];
};

const writeHtmlReport = payload => {
  const webRows = payload.results
    .flatMap(result =>
      webFeatureRowsForResult(result).map(row => {
        const errors = [...(result.networkErrors ?? []), ...(result.consoleErrors ?? [])];
        return `<tr>
          <td>Web</td>
          <td>${reportHtml(result.os)}</td>
          <td>${reportHtml(result.deviceName)}</td>
          <td>${reportHtml(row.feature)}</td>
          <td>${reportHtml(row.expected)}</td>
          <td>${reportHtml(row.actual)}</td>
          <td>${renderInlineProof(row.proof)}</td>
          <td>${summarizeErrors(errors)}</td>
          <td class="status ${statusClass(row.status)}">${reportHtml(row.status)}</td>
        </tr>`;
      })
    )
    .join('\n');
  const resultsByOs = new Map();
  for (const result of payload.results) {
    const os = result.os || 'Unknown OS';
    resultsByOs.set(os, [...(resultsByOs.get(os) ?? []), result]);
  }
  const osOrder = [
    ...['macOS', 'Windows', 'Linux'].filter(os => resultsByOs.has(os)),
    ...[...resultsByOs.keys()].filter(os => !['macOS', 'Windows', 'Linux'].includes(os)).sort(),
  ];
  const summaryRows = osOrder
    .flatMap(os => [
      `<tr class="os-group"><th colspan="12">${reportHtml(os)}</th></tr>`,
      ...resultsByOs.get(os).map(result => {
        const webRtc = result.webRtc?.status ?? 'Not verified';
        const chat = result.optimisticChat?.status ?? 'Not verified';
        const overall = webRtc === 'Pass' && chat === 'Pass' ? 'Pass' : 'Fail';
        return `<tr>
          <td>${reportHtml(result.deviceName)}</td>
          <td>${reportHtml(result.os)}</td>
          <td>${reportHtml(chat)}</td>
          <td>Not verified</td>
          <td>Not verified</td>
          <td>${reportHtml(webRtc)}</td>
          <td>Not verified</td>
          <td>${reportHtml(webRtc)}</td>
          <td>Not verified</td>
          <td>${summarizeErrors([...(result.networkErrors ?? []), ...(result.consoleErrors ?? [])])}</td>
          <td class="status ${statusClass(overall)}">${overall}</td>
          <td>${reportHtml(result.webRtc?.status === 'Fail' ? 'Desktop/WebRTC failure in covered probe.' : '')}${reportHtml(
            result.optimisticChat?.status === 'Fail' ? ' Chat optimistic-send failure in covered probe.' : ''
          )}</td>
        </tr>`;
      }),
    ])
    .join('\n');
  const mobileSummaryRow = platform => `<tr>
      <td>${platform} device/simulator</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not verified</td>
      <td>Not captured</td>
      <td class="status not-verified">Not verified</td>
      <td>This lightweight web probe did not run mobile cold-start coverage.</td>
    </tr>`;
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Managed Device Canary QA</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #111827; }
    h1, h2 { margin: 20px 0 10px; }
    table { border-collapse: collapse; width: 100%; margin: 12px 0 28px; table-layout: fixed; }
    th, td { border: 1px solid #d1d5db; padding: 8px; vertical-align: top; font-size: 12px; overflow-wrap: anywhere; }
    th { background: #f3f4f6; text-align: left; }
    figure { margin: 0; }
    img { max-width: 260px; max-height: 180px; border: 1px solid #d1d5db; background: #111827; display: block; }
    figcaption, .muted { color: #6b7280; font-size: 11px; margin-top: 4px; }
    .status { font-weight: 700; }
    .pass { color: #047857; }
    .fail { color: #b91c1c; }
    .blocked { color: #92400e; }
    .not-verified { color: #6b7280; }
    .os-group th { background: #e5e7eb; color: #111827; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Managed Device Canary QA</h1>
  <p>Created at ${escapeHtml(payload.createdAt)}. This report omits volatile device IDs by design.</p>

  <h2>Web Summary By OS</h2>
  <table>
    <thead><tr><th>Device</th><th>OS / Version</th><th>Auth</th><th>Tasks</th><th>Tool Approvals</th><th>Desktop</th><th>Browser</th><th>WebRTC</th><th>Terminal</th><th>Network Errors</th><th>Result</th><th>Notes</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table>

  <h2>iOS Summary</h2>
  <table>
    <thead><tr><th>Device</th><th>iOS Version</th><th>Auth</th><th>Tasks</th><th>Tool Approvals</th><th>Desktop</th><th>Browser</th><th>WebRTC</th><th>Terminal</th><th>Accounts Logged In</th><th>GitHub</th><th>Google</th><th>Vercel</th><th>Network Errors</th><th>Result</th><th>Notes</th></tr></thead>
    <tbody>${mobileSummaryRow('iOS')}</tbody>
  </table>

  <h2>Android Summary</h2>
  <table>
    <thead><tr><th>Device</th><th>Android Version</th><th>Auth</th><th>Tasks</th><th>Tool Approvals</th><th>Desktop</th><th>Browser</th><th>WebRTC</th><th>Terminal</th><th>Accounts Logged In</th><th>GitHub</th><th>Google</th><th>Vercel</th><th>Network Errors</th><th>Result</th><th>Notes</th></tr></thead>
    <tbody>${mobileSummaryRow('Android')}</tbody>
  </table>

  <h2>Web Feature Evidence</h2>
  <table>
    <thead><tr><th>Platform</th><th>OS / Version</th><th>Device</th><th>Feature</th><th>Expected</th><th>Actual</th><th>Inline Proof</th><th>Network / Console Errors</th><th>Result</th></tr></thead>
    <tbody>${webRows}</tbody>
  </table>
</body>
</html>`;
  fs.writeFileSync(htmlReportPath, html);
  return htmlReportPath;
};

const sanitizeUrl = value => {
  try {
    const url = new URL(value);
    return redactReportText(url.pathname + (url.search ? url.search : '')).slice(0, 240);
  } catch {
    return redactReportText(value).slice(0, 240);
  }
};

const collectVideoState = async page =>
  await page.evaluate(() => {
    const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
    const quality = video?.getVideoPlaybackQuality?.();
    const debug = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
    let frameStats = null;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const data = context?.getImageData(0, 0, canvas.width, canvas.height).data ?? null;
        if (data) {
          let total = 0;
          let totalSquared = 0;
          let nonBlack = 0;
          const pixelCount = canvas.width * canvas.height;
          for (let index = 0; index < data.length; index += 4) {
            const luma = (data[index] + data[index + 1] + data[index + 2]) / 3;
            total += luma;
            totalSquared += luma * luma;
            if (luma > 12) {
              nonBlack += 1;
            }
          }
          const mean = total / pixelCount;
          const variance = Math.max(0, totalSquared / pixelCount - mean * mean);
          frameStats = {
            mean,
            stddev: Math.sqrt(variance),
            nonBlackRatio: nonBlack / pixelCount,
          };
        }
      } catch (error) {
        frameStats = {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return {
      exists: Boolean(video),
      readyState: video?.readyState ?? null,
      paused: video?.paused ?? null,
      currentTime: video?.currentTime ?? null,
      videoWidth: video?.videoWidth ?? null,
      videoHeight: video?.videoHeight ?? null,
      decodedFrames: quality?.totalVideoFrames ?? null,
      droppedFrames: quality?.droppedVideoFrames ?? null,
      frameStats,
      webRtcConnected:
        debug?.viewerState?.webRtcConnected === true || debug?.player?.webRtcConnected === true,
      transport: debug?.viewerState?.transport ?? debug?.player?.transport ?? null,
      text: document.body.innerText.slice(0, 1200),
    };
  });

const waitForWebRtcVideoAdvancement = async (page, before, timeoutMs = 20000) => {
  const startedAt = Date.now();
  const samples = [];
  let latest = before;
  while (Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(2500);
    latest = await collectVideoState(page);
    samples.push({
      elapsedMs: Date.now() - startedAt,
      readyState: latest.readyState,
      currentTime: latest.currentTime,
      videoWidth: latest.videoWidth,
      videoHeight: latest.videoHeight,
      decodedFrames: latest.decodedFrames,
      frameStats: latest.frameStats,
      webRtcConnected: latest.webRtcConnected,
      transport: latest.transport,
    });
    const currentTimeAdvanced =
      typeof before.currentTime === 'number' &&
      typeof latest.currentTime === 'number' &&
      latest.currentTime > before.currentTime + 0.5;
    const decodedAdvanced =
      typeof before.decodedFrames === 'number' &&
      typeof latest.decodedFrames === 'number' &&
      latest.decodedFrames >= before.decodedFrames + 2;
    if (
      latest.webRtcConnected &&
      latest.videoWidth > 0 &&
      latest.videoHeight > 0 &&
      ((latest.frameStats?.nonBlackRatio ?? 0) > 0.02 ||
        (latest.frameStats?.stddev ?? 0) > 2) &&
      (currentTimeAdvanced || decodedAdvanced)
    ) {
      return {
        latest,
        samples,
        advanced: currentTimeAdvanced,
        decodedAdvanced,
      };
    }
  }

  const currentTimeAdvanced =
    typeof before.currentTime === 'number' &&
    typeof latest.currentTime === 'number' &&
    latest.currentTime > before.currentTime + 0.5;
  const decodedAdvanced =
    typeof before.decodedFrames === 'number' &&
    typeof latest.decodedFrames === 'number' &&
    latest.decodedFrames >= before.decodedFrames + 2;
  return {
    latest,
    samples,
    advanced: currentTimeAdvanced,
    decodedAdvanced,
  };
};

const findComposer = async page => {
  const candidates = [
    page.locator('.pasted-content-input').last(),
    page.locator('[contenteditable="true"]').last(),
    page.getByRole('textbox').last(),
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0 && (await candidate.isVisible().catch(() => false))) {
      return candidate;
    }
  }
  return null;
};

const clickSend = async page => {
  const candidates = [
    page.getByRole('button', { name: /send/i }).last(),
    page.locator('button[aria-label*="Send" i]').last(),
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0 && (await candidate.isVisible().catch(() => false))) {
      await candidate.click();
      return true;
    }
  }
  await page.keyboard.press('Enter');
  return true;
};

const runTarget = async target => {
  const networkErrors = [];
  const consoleErrors = [];
  const profile = path.resolve(target.profile);
  fs.mkdirSync(profile, { recursive: true });
  const releaseProfileLock = await acquireProfileLock(profile);
  const context = await chromium.launchPersistentContext(profile, {
    headless,
    viewport: { width: 1600, height: 1000 },
    args: ['--use-fake-ui-for-media-stream'],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      consoleErrors.push(`${message.type()}: ${message.text().slice(0, 500)}`);
    }
  });
  page.on('requestfailed', request => {
    networkErrors.push(`${request.method()} ${sanitizeUrl(request.url())}: ${request.failure()?.errorText}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) {
      networkErrors.push(`${response.request().method()} ${sanitizeUrl(response.url())}: ${response.status()}`);
    }
  });

  const stamp = `${target.os.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`;
  const desktopUrl = `${baseUrl}/devices/${target.deviceId}/workspaces/${workspaceId}/desktop?debug=managed-prd-probe-${stamp}`;
  const chatUrl = `${baseUrl}/devices/${target.deviceId}/workspaces/${workspaceId}/chats?debug=managed-prd-probe-${stamp}`;
  const result = {
    os: target.os,
    deviceName: target.deviceName,
    desktopUrl,
    chatUrl,
    screenshots: {},
    webRtc: { status: 'Not verified' },
    optimisticChat: { status: 'Not verified' },
    networkErrors,
    consoleErrors,
  };

  try {
    await page.goto(desktopUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForTimeout(5000);
    result.screenshots.desktopInitial = path.join(screenshotDir, `${stamp}-desktop-initial.png`);
    await page.screenshot({ path: result.screenshots.desktopInitial, fullPage: true });
    await page.waitForFunction(
      () => {
        const debug = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
        return (
          debug?.viewerState?.webRtcConnected === true ||
          debug?.player?.webRtcConnected === true ||
          Boolean(document.querySelector('[data-testid="webrtc-live-stream-video"]'))
        );
      },
      undefined,
      { timeout: 90000 }
    );
    const before = await collectVideoState(page);
    const advancement = await waitForWebRtcVideoAdvancement(page, before, 20000);
    const after = advancement.latest;
    result.screenshots.desktopAfter = path.join(screenshotDir, `${stamp}-desktop-after.png`);
    await page.screenshot({ path: result.screenshots.desktopAfter, fullPage: true });
    result.webRtc = {
      status:
        after.webRtcConnected &&
        after.videoWidth > 0 &&
        after.videoHeight > 0 &&
        ((after.frameStats?.nonBlackRatio ?? 0) > 0.02 || (after.frameStats?.stddev ?? 0) > 2) &&
        (advancement.advanced || advancement.decodedAdvanced)
          ? 'Pass'
          : 'Fail',
      before,
      after,
      samples: advancement.samples,
      advanced: advancement.advanced,
      decodedAdvanced: advancement.decodedAdvanced,
    };
  } catch (error) {
    result.webRtc = {
      status: 'Fail',
      error: error instanceof Error ? error.message : String(error),
    };
    result.screenshots.desktopFailure = path.join(screenshotDir, `${stamp}-desktop-failure.png`);
    await page.screenshot({ path: result.screenshots.desktopFailure, fullPage: true }).catch(() => {});
  }

  try {
    const message = `PRD optimistic ${target.os} ${Date.now()}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForTimeout(5000);
    const composer = await findComposer(page);
    if (!composer) {
      throw new Error('Chat composer not found');
    }
    await composer.click();
    await page.keyboard.type(message);
    await clickSend(page);
    await page.waitForTimeout(500);
    const textAfterSend = await page.evaluate(() => document.body.innerText);
    result.screenshots.chatAfterSend = path.join(screenshotDir, `${stamp}-chat-after-send.png`);
    await page.screenshot({ path: result.screenshots.chatAfterSend, fullPage: true });
    result.optimisticChat = {
      status: textAfterSend.includes(message) && !/^Loading conversation$/m.test(textAfterSend)
        ? 'Pass'
        : 'Fail',
      message,
      visibleImmediately: textAfterSend.includes(message),
      loadingConversationVisible: textAfterSend.includes('Loading conversation'),
    };
  } catch (error) {
    result.optimisticChat = {
      status: 'Fail',
      error: error instanceof Error ? error.message : String(error),
    };
    result.screenshots.chatFailure = path.join(screenshotDir, `${stamp}-chat-failure.png`);
    await page.screenshot({ path: result.screenshots.chatFailure, fullPage: true }).catch(() => {});
  }

  await context.close();
  releaseProfileLock();
  return result;
};

const results = [];
for (const target of targets) {
  console.log(`[managed-web-prd-probe] ${target.os} ${target.deviceName}`);
  results.push(await runTarget(target));
}

const payload = { createdAt: new Date().toISOString(), results };
fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2));
const reportPath = writeHtmlReport(payload);
console.log(JSON.stringify({ outputPath, htmlReportPath: reportPath, results }, null, 2));

if (results.some(result => result.webRtc.status === 'Fail' || result.optimisticChat.status === 'Fail')) {
  process.exitCode = 1;
}
