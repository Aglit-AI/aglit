import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const targetUrl = process.env.TARGET_URL;
const persistentContextDir = process.env.PERSISTENT_CONTEXT_DIR?.trim() || '';
const keepOpen = process.env.KEEP_OPEN === '1';
const headed = process.env.HEADLESS === '0';
const verificationEmail = process.env.VERIFICATION_EMAIL?.trim() || '';
const verificationCode = process.env.VERIFICATION_CODE?.trim() || '';
const verificationCodeFile = process.env.VERIFICATION_CODE_FILE?.trim() || '';
const chromeExecutablePath = process.env.CHROME_EXECUTABLE_PATH?.trim() || '';
const probeTimeoutMs = Number(process.env.PROBE_TIMEOUT_MS || 90000);
const webRtcConnectTimeoutMs = Number(process.env.WEBRTC_CONNECT_TIMEOUT_MS || 90000);
const keyboardProbeText = process.env.WEBRTC_PROBE_TYPED_TEXT ?? '';
const submitKeyboardProbeText = process.env.WEBRTC_PROBE_SUBMIT_TEXT === '1';
const probeCommandKeys = process.env.WEBRTC_PROBE_COMMAND_KEYS === '1';
const postInteractionStabilityMs = Number(process.env.POST_INTERACTION_STABILITY_MS || 0);
const requireMoveInput = process.env.WEBRTC_REQUIRE_MOVE_INPUT !== '0';
const requireNonBlackVideo = process.env.WEBRTC_REQUIRE_NON_BLACK_VIDEO !== '0';
const preflightAuth = process.env.PREFLIGHT_AUTH === '1';
const publicPreflightAuth = process.env.PUBLIC_PREFLIGHT_AUTH === '1';
const publicAuthSessionId = process.env.PUBLIC_AUTH_SESSION_ID?.trim() || '';
const publicAuthCsrfToken = process.env.PUBLIC_AUTH_CSRF_TOKEN?.trim() || '';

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

await context.addInitScript(() => {
  const installDataChannelSendProbe = () => {
    const DataChannel = window.RTCDataChannel;
    if (!DataChannel?.prototype || DataChannel.prototype.__aglitSendProbeInstalled) {
      return;
    }
    const originalSend = DataChannel.prototype.send;
    Object.defineProperty(DataChannel.prototype, '__aglitSendProbeInstalled', {
      value: true,
      configurable: true,
    });
    window.__aglitWebRtcDataChannelSends = [];
    DataChannel.prototype.send = function sendWithProbe(data) {
      window.__aglitWebRtcDataChannelSends.push({
        ts: Date.now(),
        label: this.label,
        readyState: this.readyState,
        size:
          typeof data === 'string'
            ? data.length
            : data && typeof data.byteLength === 'number'
              ? data.byteLength
              : null,
        sample: typeof data === 'string' ? data.slice(0, 300) : null,
      });
      return originalSend.call(this, data);
    };
  };
  installDataChannelSendProbe();
});

await context.addInitScript(() => {
  const parseCandidateType = candidate => {
    if (typeof candidate !== 'string') {
      return null;
    }
    const match = candidate.match(/\btyp\s+([a-z0-9]+)/i);
    return match?.[1]?.toLowerCase() ?? null;
  };
  const sanitizeIceServers = iceServers =>
    Array.isArray(iceServers)
      ? iceServers.map(server => ({
          urls: server?.urls ?? null,
          username: server?.username ? '[set]' : null,
          credential: server?.credential ? '[set]' : null,
        }))
      : [];
  const RealRTCPeerConnection = window.RTCPeerConnection;
  if (!RealRTCPeerConnection || RealRTCPeerConnection.__aglitProbeInstalled) {
    return;
  }
  const probedPeers = [];
  window.__aglitWebRtcPeerConnections = [];
  function ProbedRTCPeerConnection(configuration, ...args) {
    const peer = new RealRTCPeerConnection(configuration, ...args);
    const record = {
      id: window.__aglitWebRtcPeerConnections.length + 1,
      createdAt: Date.now(),
      requestedIceServers: sanitizeIceServers(configuration?.iceServers),
      effectiveIceServers: sanitizeIceServers(peer.getConfiguration?.().iceServers),
      states: [],
      localCandidates: [],
      remoteCandidates: [],
      addIceCandidateErrors: [],
      stats: null,
    };
    probedPeers.push(peer);
    window.__aglitWebRtcPeerConnections.push(record);
    const recordState = source => {
      record.states.push({
        ts: Date.now(),
        source,
        signalingState: peer.signalingState,
        iceGatheringState: peer.iceGatheringState,
        iceConnectionState: peer.iceConnectionState,
        connectionState: peer.connectionState,
      });
      if (record.states.length > 80) {
        record.states.shift();
      }
    };
    recordState('create');
    peer.addEventListener('icecandidate', event => {
      if (!event.candidate) {
        record.localCandidates.push({ ts: Date.now(), end: true });
        return;
      }
      const candidate = event.candidate.toJSON?.() ?? event.candidate;
      record.localCandidates.push({
        ts: Date.now(),
        candidateType: parseCandidateType(candidate?.candidate),
        protocol: candidate?.protocol ?? null,
        address: candidate?.address ? '[redacted]' : null,
        port: candidate?.port ? '[redacted]' : null,
        relatedAddress: candidate?.relatedAddress ? '[redacted]' : null,
        relatedPort: candidate?.relatedPort ? '[redacted]' : null,
        rawPrefix:
          typeof candidate?.candidate === 'string' ? candidate.candidate.slice(0, 140) : null,
      });
    });
    for (const eventName of [
      'connectionstatechange',
      'iceconnectionstatechange',
      'icegatheringstatechange',
      'signalingstatechange',
    ]) {
      peer.addEventListener(eventName, () => recordState(eventName));
    }
    const originalAddIceCandidate = peer.addIceCandidate.bind(peer);
    peer.addIceCandidate = async candidate => {
      const rawCandidate =
        typeof candidate?.candidate === 'string'
          ? candidate.candidate
          : typeof candidate === 'string'
            ? candidate
            : null;
      record.remoteCandidates.push({
        ts: Date.now(),
        candidateType: parseCandidateType(rawCandidate),
        rawPrefix: rawCandidate ? rawCandidate.slice(0, 140) : null,
      });
      try {
        return await originalAddIceCandidate(candidate);
      } catch (error) {
        record.addIceCandidateErrors.push({
          ts: Date.now(),
          message: error?.message ?? String(error),
        });
        throw error;
      }
    };
    return peer;
  }
  ProbedRTCPeerConnection.prototype = RealRTCPeerConnection.prototype;
  Object.setPrototypeOf(ProbedRTCPeerConnection, RealRTCPeerConnection);
  Object.defineProperty(ProbedRTCPeerConnection, '__aglitProbeInstalled', {
    value: true,
    configurable: true,
  });
  window.RTCPeerConnection = ProbedRTCPeerConnection;
  window.__aglitCollectWebRtcProbeStats = async () => {
    const records = window.__aglitWebRtcPeerConnections ?? [];
    await Promise.all(
      records.map(async (record, index) => {
        const peer = probedPeers[index];
        if (!peer?.getStats) {
          return;
        }
        const stats = await peer.getStats().catch(error => {
          record.stats = { error: error?.message ?? String(error) };
          return null;
        });
        if (!stats) {
          return;
        }
        const candidatesById = new Map();
        const selectedPairs = [];
        const transportStats = [];
        stats.forEach(report => {
          if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
            candidatesById.set(report.id, {
              id: report.id,
              type: report.type,
              candidateType: report.candidateType ?? null,
              protocol: report.protocol ?? null,
              networkType: report.networkType ?? null,
              address: report.address || report.ip ? '[redacted]' : null,
              port: report.port ? '[redacted]' : null,
            });
          }
        });
        stats.forEach(report => {
          if (report.type === 'candidate-pair' && report.selected) {
            selectedPairs.push({
              id: report.id,
              state: report.state ?? null,
              nominated: report.nominated ?? null,
              localCandidateId: report.localCandidateId ?? null,
              remoteCandidateId: report.remoteCandidateId ?? null,
              localCandidate: candidatesById.get(report.localCandidateId) ?? null,
              remoteCandidate: candidatesById.get(report.remoteCandidateId) ?? null,
              currentRoundTripTime: report.currentRoundTripTime ?? null,
              bytesSent: report.bytesSent ?? null,
              bytesReceived: report.bytesReceived ?? null,
            });
          }
          if (report.type === 'transport') {
            transportStats.push({
              id: report.id,
              selectedCandidatePairId: report.selectedCandidatePairId ?? null,
              dtlsState: report.dtlsState ?? null,
              iceState: report.iceState ?? null,
            });
          }
        });
        record.stats = {
          selectedPairs,
          transportStats,
          localCandidateTypes: Array.from(
            new Set(
              [...candidatesById.values()]
                .filter(candidate => candidate.type === 'local-candidate')
                .map(candidate => candidate.candidateType)
                .filter(Boolean)
            )
          ),
          remoteCandidateTypes: Array.from(
            new Set(
              [...candidatesById.values()]
                .filter(candidate => candidate.type === 'remote-candidate')
                .map(candidate => candidate.candidateType)
                .filter(Boolean)
            )
          ),
        };
      })
    );
    return records;
  };
});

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
}, Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0 ? probeTimeoutMs : 90000);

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
      url.includes('/live-streams/desktop/start') ||
      url.includes('/remote-desktop/webrtc/input'))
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
const extractScopedPathIds = url => {
  const match = url.pathname.match(
    /^\/devices\/([^/]+)\/workspaces\/([^/]+)(?:\/|$)/
  );
  return {
    deviceId: match?.[1] ? decodeURIComponent(match[1]) : '',
    workspaceId: match?.[2] ? decodeURIComponent(match[2]) : '',
  };
};
const buildWorkspaceAuthApiUrl = () => {
  const url = new URL('/remote-access/api/auth', parsedTargetUrl.origin);
  const scopedPathIds = extractScopedPathIds(parsedTargetUrl);
  const workspaceId =
    parsedTargetUrl.searchParams.get('workspaceId')?.trim() || scopedPathIds.workspaceId;
  const deviceId = parsedTargetUrl.searchParams.get('deviceId')?.trim() || scopedPathIds.deviceId;
  if (workspaceId) {
    url.searchParams.set('workspaceId', workspaceId);
  }
  if (deviceId) {
    url.searchParams.set('deviceId', deviceId);
  }
  return url.toString();
};

const workspaceAuthApiUrl = buildWorkspaceAuthApiUrl();
const publicEmailVerifyApiUrl = new URL('/auth/email/verify-code', parsedTargetUrl.origin).toString();
let resolvedVerificationCode = verificationCode;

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

const runPreflightAuth = async () => {
  if (!preflightAuth) {
    return;
  }
  const code = await resolveVerificationCode();
  if (!verificationEmail || !code) {
    throw new Error('PREFLIGHT_AUTH requires VERIFICATION_EMAIL and VERIFICATION_CODE');
  }
  const response = await context.request.post(workspaceAuthApiUrl, {
    data: {
      email: verificationEmail,
      code,
    },
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
  });
  console.log(`[auth] preflight ${response.status()} ${workspaceAuthApiUrl}`);
  if (!response.ok()) {
    const body = await response.text().catch(() => '');
    throw new Error(`Preflight auth failed with ${response.status()}: ${body.slice(0, 500)}`);
  }
  const setCookieHeaders = [];
  if (typeof response.headersArray === 'function') {
    for (const header of await response.headersArray()) {
      if (header.name.toLowerCase() === 'set-cookie') {
        setCookieHeaders.push(header.value);
      }
    }
  }
  const flattenedSetCookie = response.headers()['set-cookie'];
  if (flattenedSetCookie) {
    setCookieHeaders.push(flattenedSetCookie);
  }
  const cookies = setCookieHeaders
    .map(header => parseSetCookieHeader(header, targetUrl))
    .filter(Boolean);
  if (cookies.length === 0) {
    throw new Error('Preflight auth succeeded but did not return a Set-Cookie header');
  }
  await context.addCookies(cookies);
};

const runPublicPreflightAuth = async () => {
  if (!publicPreflightAuth) {
    return;
  }
  const code = await resolveVerificationCode();
  if (!verificationEmail || !code) {
    throw new Error('PUBLIC_PREFLIGHT_AUTH requires VERIFICATION_EMAIL and VERIFICATION_CODE');
  }
  const response = await context.request.post(publicEmailVerifyApiUrl, {
    data: {
      email: verificationEmail,
      code,
    },
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
  });
  console.log(`[auth] public-preflight ${response.status()} ${publicEmailVerifyApiUrl}`);
  if (!response.ok()) {
    const body = await response.text().catch(() => '');
    throw new Error(`Public preflight auth failed with ${response.status()}: ${body.slice(0, 500)}`);
  }
  const setCookieHeaders = [];
  if (typeof response.headersArray === 'function') {
    for (const header of await response.headersArray()) {
      if (header.name.toLowerCase() === 'set-cookie') {
        setCookieHeaders.push(header.value);
      }
    }
  }
  const flattenedSetCookie = response.headers()['set-cookie'];
  if (flattenedSetCookie) {
    setCookieHeaders.push(flattenedSetCookie);
  }
  const cookies = setCookieHeaders
    .map(header => parseSetCookieHeader(header, publicEmailVerifyApiUrl))
    .filter(Boolean);
  if (cookies.length === 0) {
    throw new Error('Public preflight auth succeeded but did not return a Set-Cookie header');
  }
  await context.addCookies(cookies);
};

const waitForEmailVerificationUi = async () => {
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('Email Verification') ||
      (/Login/i.test(document.body.innerText) && /Send Code/i.test(document.body.innerText)),
    {
      timeout: 30000,
    }
  );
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
      response => response.url().includes('/remote-access/api/auth') && response.request().method() === 'POST',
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
      response => response.url().includes('/remote-access/api/auth') && response.request().method() === 'POST',
      { timeout: 30000 }
    ).catch(() => null),
    verifyButton.click(),
  ]);
};

const waitForVerificationCodeFile = async filePath => {
  const resolved = path.resolve(filePath);
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const code = fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8').trim() : '';
    if (/^\d{6}$/.test(code)) {
      return code;
    }
    await page.waitForTimeout(1000);
  }
  throw new Error(`Timed out waiting for verification code file: ${resolved}`);
};

const resolveVerificationCode = async () => {
  if (!resolvedVerificationCode && verificationCodeFile) {
    resolvedVerificationCode = await waitForVerificationCodeFile(verificationCodeFile);
    console.log(`[auth] code-file ${path.resolve(verificationCodeFile)}`);
  }
  return resolvedVerificationCode;
};

await runPublicPreflightAuth();
await runPreflightAuth();

if (publicAuthSessionId || publicAuthCsrfToken) {
  const authCookies = [];
  if (publicAuthSessionId) {
    authCookies.push({
      name: 'aglit_session_id',
      value: publicAuthSessionId,
      url: parsedTargetUrl.origin,
      httpOnly: true,
      secure: parsedTargetUrl.protocol === 'https:',
      sameSite: 'Lax',
    });
  }
  if (publicAuthCsrfToken) {
    authCookies.push({
      name: 'aglit_csrf_token',
      value: publicAuthCsrfToken,
      url: parsedTargetUrl.origin,
      httpOnly: false,
      secure: parsedTargetUrl.protocol === 'https:',
      sameSite: 'Lax',
    });
  }
  await context.addCookies(authCookies);
  console.log(`[auth] injected-public-session cookies=${authCookies.length}`);
}

await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(8000);

const pageText = await page.evaluate(() => document.body.innerText);
if (pageText.includes('Email Verification') || (/Login/i.test(pageText) && /Send Code/i.test(pageText))) {
  let codeToVerify = await resolveVerificationCode();
  if (verificationEmail && !codeToVerify) {
    await requestCodeThroughUi(verificationEmail);
    console.log(`[auth] request-code ui ${workspaceAuthApiUrl}`);
    await page.waitForTimeout(1000);
  }

  if (codeToVerify) {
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
    await verifyCodeThroughUi(codeToVerify);
    console.log(`[auth] verify-code ui ${workspaceAuthApiUrl}`);
    await page.waitForTimeout(6000);
  }
}

const video = page.getByTestId('webrtc-live-stream-video');
const surface = page.getByTestId('webrtc-live-stream-surface');
const container = page.getByTestId('webrtc-live-stream-interactive-container');
const appSurface = page.locator('[role="application"]').first();
const image = page.locator('[role="application"] img').first();

const getWebRtcProbeState = async () => {
  const debugState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
  const pcProbe =
    typeof window.__aglitCollectWebRtcProbeStats === 'function'
      ? await window.__aglitCollectWebRtcProbeStats()
      : (window.__aglitWebRtcPeerConnections ?? null);
  const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
  const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
  const remoteStream = debugState?.viewerState?.remoteStream ?? null;
  const streamTracks =
    remoteStream && typeof remoteStream.getTracks === 'function'
      ? remoteStream.getTracks().map(track => ({
          kind: track.kind,
          readyState: track.readyState,
          muted: track.muted,
          enabled: track.enabled,
        }))
      : [];
  return {
    webRtcConnected:
      debugState?.viewerState?.webRtcConnected === true ||
      debugState?.player?.webRtcConnected === true,
    webRtcBootstrapping:
      debugState?.viewerState?.webRtcBootstrapping === true ||
      debugState?.player?.webRtcBootstrapping === true,
    hasRemoteStream: Boolean(remoteStream),
    streamTracks,
    videoExists: Boolean(video),
    videoState: video
      ? {
          readyState: video.readyState,
          paused: video.paused,
          currentTime: video.currentTime,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
        }
      : null,
    containerExists: Boolean(container),
    pcProbe,
    debugState,
    text: document.body.innerText.slice(0, 2000),
  };
};

const sampleWebRtcVideoPixels = async () =>
  page.evaluate(() => {
    const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
    if (!(video instanceof HTMLVideoElement) || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }
    const canvas = document.createElement('canvas');
    const width = Math.min(160, video.videoWidth);
    const height = Math.min(100, video.videoHeight);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return null;
    }
    try {
      ctx.drawImage(video, 0, 0, width, height);
      const data = ctx.getImageData(0, 0, width, height).data;
      let nonBlackPixels = 0;
      let luminanceTotal = 0;
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index] ?? 0;
        const g = data[index + 1] ?? 0;
        const b = data[index + 2] ?? 0;
        const luminance = (r + g + b) / 3;
        luminanceTotal += luminance;
        if (luminance > 12) {
          nonBlackPixels += 1;
        }
      }
      const pixelCount = data.length / 4;
      return {
        width,
        height,
        pixelCount,
        nonBlackPixels,
        nonBlackRatio: pixelCount > 0 ? nonBlackPixels / pixelCount : 0,
        averageLuminance: pixelCount > 0 ? luminanceTotal / pixelCount : 0,
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

const getDataChannelSendTypes = sends => {
  if (!Array.isArray(sends)) {
    return [];
  }
  return sends
    .map(send => {
      if (!send || typeof send.sample !== 'string') {
        return null;
      }
      try {
        return JSON.parse(send.sample).type ?? null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
};

const parseDataChannelSendSamples = sends => {
  if (!Array.isArray(sends)) {
    return [];
  }
  return sends
    .map(send => {
      if (!send || typeof send.sample !== 'string') {
        return null;
      }
      try {
        return JSON.parse(send.sample);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
};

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

const connectTimeout =
  Number.isFinite(webRtcConnectTimeoutMs) && webRtcConnectTimeoutMs > 0
    ? webRtcConnectTimeoutMs
    : 90000;
try {
  await page.waitForFunction(
    () => {
      const debugState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
      return (
        debugState?.viewerState?.webRtcConnected === true ||
        debugState?.player?.webRtcConnected === true
      );
    },
    { timeout: connectTimeout }
  );
} catch (error) {
  const failedState = await page.evaluate(getWebRtcProbeState);
  console.log(JSON.stringify({ phase: 'webrtc-connect-timeout', failedState }, null, 2));
  throw new Error(`WebRTC did not reach connected state within ${connectTimeout}ms`);
}

try {
  await page.waitForFunction(
    () => {
      const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
      return (
        video instanceof HTMLVideoElement &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      );
    },
    { timeout: Math.min(connectTimeout, 45000) }
  );
} catch (error) {
  const failedState = await page.evaluate(getWebRtcProbeState);
  const failedVideoPixels = await sampleWebRtcVideoPixels();
  console.log(
    JSON.stringify({ phase: 'webrtc-video-decode-timeout', failedState, failedVideoPixels }, null, 2)
  );
  throw new Error('WebRTC connected but video did not become renderable');
}

const connectedState = await page.evaluate(getWebRtcProbeState);
const connectedVideoPixels = await sampleWebRtcVideoPixels();
console.log(
  JSON.stringify({ phase: 'webrtc-connected', connectedState, connectedVideoPixels }, null, 2)
);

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
  if (keyboardProbeText) {
    await page.keyboard.type(keyboardProbeText);
    await page.waitForTimeout(1000);
    if (submitKeyboardProbeText) {
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
    }
  }
  if (probeCommandKeys) {
    await page.keyboard.press('Meta+ArrowRight');
    await page.waitForTimeout(300);
    await page.keyboard.press('Meta+Space').catch(error => {
      console.log(
        JSON.stringify(
          {
            phase: 'command-space-probe-warning',
            message: error instanceof Error ? error.message : String(error),
          },
          null,
          2
        )
      );
    });
    await page.waitForTimeout(500);
  }
  await page.mouse.wheel(0, 420);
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

let stabilityStart = null;
let stabilityEnd = null;
if (postInteractionStabilityMs > 0) {
  stabilityStart = await page.evaluate(async () => {
    const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
    const pcState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
    const pcProbe =
      typeof window.__aglitCollectWebRtcProbeStats === 'function'
        ? await window.__aglitCollectWebRtcProbeStats()
        : (window.__aglitWebRtcPeerConnections ?? null);
    return {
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
      pcProbe,
      dataChannelSends: window.__aglitWebRtcDataChannelSends ?? [],
    };
  });

  const startedAt = Date.now();
  while (Date.now() - startedAt < postInteractionStabilityMs) {
    if (await surface.count()) {
      const surfaceBox = await surface.boundingBox();
      if (surfaceBox) {
        const elapsed = Date.now() - startedAt;
        const xRatio = elapsed % 20_000 < 10_000 ? 0.35 : 0.55;
        const yRatio = elapsed % 30_000 < 15_000 ? 0.35 : 0.5;
        await page.mouse.move(
          Math.round(surfaceBox.x + Math.min(surfaceBox.width - 20, Math.max(20, surfaceBox.width * xRatio))),
          Math.round(surfaceBox.y + Math.min(surfaceBox.height - 20, Math.max(20, surfaceBox.height * yRatio))),
          { steps: 4 }
        );
      }
    }
    await page.waitForTimeout(Math.min(5000, Math.max(250, postInteractionStabilityMs - (Date.now() - startedAt))));
  }

  stabilityEnd = await page.evaluate(async () => {
    const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
    const pcState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
    const pcProbe =
      typeof window.__aglitCollectWebRtcProbeStats === 'function'
        ? await window.__aglitCollectWebRtcProbeStats()
        : (window.__aglitWebRtcPeerConnections ?? null);
    return {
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
      pcProbe,
      dataChannelSends: window.__aglitWebRtcDataChannelSends ?? [],
    };
  });
  console.log(JSON.stringify({ phase: 'stability', stabilityStart, stabilityEnd }, null, 2));
}

const postInteraction = await page.evaluate(async () => {
  const video = document.querySelector('[data-testid="webrtc-live-stream-video"]');
  const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
  const pcState = window.__aglitRemoteDesktopWebRtcDebugState ?? null;
  const pcProbe =
    typeof window.__aglitCollectWebRtcProbeStats === 'function'
      ? await window.__aglitCollectWebRtcProbeStats()
      : (window.__aglitWebRtcPeerConnections ?? null);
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
    pcProbe,
    dataChannelSends: window.__aglitWebRtcDataChannelSends ?? [],
    text: document.body.innerText.slice(0, 5000),
  };
});
const postInteractionVideoPixels = await sampleWebRtcVideoPixels();

console.log(
  JSON.stringify(
    { phase: 'post-interaction', postInteraction, postInteractionVideoPixels },
    null,
    2
  )
);
console.log(JSON.stringify({ phase: 'post-interaction-requests', postInteractionRequests }, null, 2));

if (!postInteraction.pcState?.viewerState?.webRtcConnected && !postInteraction.pcState?.player?.webRtcConnected) {
  throw new Error('WebRTC was not connected after interaction');
}
if (!Array.isArray(postInteraction.dataChannelSends) || postInteraction.dataChannelSends.length === 0) {
  throw new Error('No WebRTC data-channel sends were observed after click/scroll interaction');
}
const dataChannelSendTypes = getDataChannelSendTypes(postInteraction.dataChannelSends);
const dataChannelSendSamples = parseDataChannelSendSamples(postInteraction.dataChannelSends);
if (requireMoveInput && !dataChannelSendTypes.includes('move')) {
  throw new Error(
    `No WebRTC mouse move input was sent; observed sends: ${dataChannelSendTypes.join(', ')}`
  );
}
if (keyboardProbeText && !dataChannelSendTypes.includes('type')) {
  throw new Error(
    `No WebRTC keyboard type input was sent; observed sends: ${dataChannelSendTypes.join(', ')}`
  );
}
if (probeCommandKeys) {
  const hasCommandRight = dataChannelSendSamples.some(
    sample =>
      sample?.type === 'key' &&
      sample?.key === 'right' &&
      sample?.modifiers?.command === true
  );
  const hasCommandSpace = dataChannelSendSamples.some(
    sample =>
      sample?.type === 'key' &&
      sample?.key === 'space' &&
      sample?.modifiers?.command === true
  );
  if (!hasCommandRight) {
    throw new Error('No WebRTC Meta+ArrowRight key packet was observed');
  }
  if (!hasCommandSpace) {
    console.log(
      JSON.stringify(
        {
          phase: 'command-space-not-observed',
          note: 'Local macOS may intercept physical Command+Space before Chrome receives it.',
        },
        null,
        2
      )
    );
  }
}
if (
  requireNonBlackVideo &&
  (!postInteractionVideoPixels ||
    typeof postInteractionVideoPixels.nonBlackRatio !== 'number' ||
    postInteractionVideoPixels.nonBlackRatio < 0.02)
) {
  throw new Error(
    `WebRTC video pixel sample appears black: ${JSON.stringify(postInteractionVideoPixels)}`
  );
}
if (postInteractionStabilityMs > 0) {
  const startTime = stabilityStart?.videoState?.currentTime;
  const endTime = stabilityEnd?.videoState?.currentTime;
  if (
    typeof startTime !== 'number' ||
    typeof endTime !== 'number' ||
    endTime <= startTime + Math.min(5, postInteractionStabilityMs / 3000)
  ) {
    throw new Error('WebRTC video did not advance during post-interaction stability window');
  }
  const endPeerConnected =
    stabilityEnd?.pcState?.viewerState?.webRtcConnected === true ||
    stabilityEnd?.pcState?.player?.webRtcConnected === true;
  if (!endPeerConnected) {
    throw new Error('WebRTC was not connected at the end of the stability window');
  }
  const endDataChannelSends = Array.isArray(stabilityEnd?.dataChannelSends)
    ? stabilityEnd.dataChannelSends
    : [];
  if (endDataChannelSends.length < postInteraction.dataChannelSends.length) {
    throw new Error('WebRTC data-channel send tracking regressed during stability window');
  }
}
clearTimeout(hardTimeout);
await shutdown(0);
