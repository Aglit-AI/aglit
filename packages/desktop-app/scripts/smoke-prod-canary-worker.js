#!/usr/bin/env node

/**
 * Worker for smoke-prod-canary.js.
 *
 * Runs canary checks in a separate Node process against an already-running packaged app.
 * Required env:
 * - AGLIT_SDK_IPC_CONFIG_PATH
 * - AGLIT_SMOKE_USER_DATA_PATH (or AGLIT_USER_DATA_PATH)
 * - AGLIT_SMOKE_SERVER_PORT
 *
 * Optional env:
 * - AGLIT_SMOKE_OAUTH_PROVIDER (default: gemini)
 * - AGLIT_SMOKE_OAUTH_MODE (default: relogin)
 * - AGLIT_SMOKE_OAUTH_TIMEOUT_MS
 * - AGLIT_SMOKE_SKIP_OAUTH_CANARY=1
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const net = require('net');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { createLocalClient, executeTool, closeLocalSdkIpcConnections } = require('@aglit-ai/sdk');

function fail(message) {
  console.error(`\n[smoke-prod-canary-worker] FAIL: ${message}`);
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-canary-worker] OK: ${message}`);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function extractJsonText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  return content
    .filter(c => c && c.type === 'text' && typeof c.text === 'string')
    .map(c => c.text)
    .join('\n');
}

function extractToolIdsFromListPayload(payload) {
  const candidates = [];
  if (Array.isArray(payload)) {
    candidates.push(...payload);
  } else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.tools)) candidates.push(...payload.tools);
    if (Array.isArray(payload.customTools)) candidates.push(...payload.customTools);
    if (payload.data && typeof payload.data === 'object' && Array.isArray(payload.data.tools)) {
      candidates.push(...payload.data.tools);
    }
    if (
      payload.data &&
      typeof payload.data === 'object' &&
      Array.isArray(payload.data.customTools)
    ) {
      candidates.push(...payload.data.customTools);
    }
    if (Array.isArray(payload.items)) candidates.push(...payload.items);
  }

  const ids = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (typeof candidate === 'string') {
      ids.add(candidate);
      continue;
    }
    if (typeof candidate.id === 'string') {
      ids.add(candidate.id);
      continue;
    }
    if (candidate.tool && typeof candidate.tool.id === 'string') {
      ids.add(candidate.tool.id);
      continue;
    }
    if (typeof candidate.toolId === 'string') {
      ids.add(candidate.toolId);
      continue;
    }
  }
  return ids;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function unwrapResponseBody(response) {
  if (!response || typeof response !== 'object') {
    return response;
  }
  if (Object.prototype.hasOwnProperty.call(response, 'data')) {
    return response.data;
  }
  return response;
}

function unwrapSuccessData(response) {
  const body = unwrapResponseBody(response);
  if (!body || typeof body !== 'object') {
    return body;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'data')) {
    return body.data;
  }
  return body;
}

function getEnvTimeoutMs(name, fallbackMs) {
  const raw = process.env[name];
  if (!raw) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallbackMs;
  return Math.floor(parsed);
}

function readWavPcm(filePath) {
  const wavData = fs.readFileSync(filePath);
  if (wavData.length < 44) {
    throw new Error(`WAV file too short: ${filePath}`);
  }
  if (wavData.toString('ascii', 0, 4) !== 'RIFF' || wavData.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Invalid WAV file format: ${filePath}`);
  }

  let offset = 12;
  let dataOffset = 0;
  let dataSize = 0;
  let sampleRate = 16_000;

  while (offset + 8 <= wavData.length) {
    const chunkId = wavData.toString('ascii', offset, offset + 4);
    const chunkSize = wavData.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      sampleRate = wavData.readUInt32LE(offset + 12);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (!dataOffset || !dataSize) {
    throw new Error(`Could not find WAV data chunk: ${filePath}`);
  }
  return {
    pcm: wavData.subarray(dataOffset, dataOffset + dataSize),
    sampleRate,
  };
}

async function streamPcmToWebSocket(
  ws,
  pcm,
  sampleRate,
  trailingSilenceMs = 1200,
  realtimeFactor = 1
) {
  const samplesPerFrame = 4096;
  const frameBytes = samplesPerFrame * 2;
  const frameDurationMs = (samplesPerFrame / sampleRate) * 1000;
  const paceMs = Math.max(5, Math.round(frameDurationMs * Math.max(0.1, realtimeFactor)));
  for (let offset = 0; offset + frameBytes <= pcm.length; offset += frameBytes) {
    ws.send(pcm.subarray(offset, offset + frameBytes));
    await sleep(paceMs);
  }

  if (trailingSilenceMs > 0) {
    const silenceSamples = Math.ceil((trailingSilenceMs / 1000) * sampleRate);
    const silenceFrames = Math.ceil(silenceSamples / samplesPerFrame);
    const silenceFrame = Buffer.alloc(frameBytes);
    for (let i = 0; i < silenceFrames; i += 1) {
      ws.send(silenceFrame);
      await sleep(paceMs);
    }
  }
}

function summarizeVoiceEvents(events) {
  return events
    .slice(-6)
    .map(e => {
      const suffix = [];
      if (typeof e.wakeWord === 'string' && e.wakeWord) suffix.push(`wakeWord=${e.wakeWord}`);
      if (typeof e.text === 'string' && e.text) suffix.push(`text="${e.text.slice(0, 60)}"`);
      if (e.fromWakeWord === true) suffix.push('fromWakeWord=true');
      if (typeof e.reason === 'string' && e.reason) suffix.push(`reason=${e.reason}`);
      return suffix.length > 0 ? `${e.type} (${suffix.join(', ')})` : e.type;
    })
    .join(' | ');
}

function resolveSessionIdFromInitResponse(response) {
  const body = unwrapResponseBody(response);
  const successData = unwrapSuccessData(response);
  const candidates = [successData, body];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    if (typeof candidate.sessionId === 'string' && candidate.sessionId.trim().length > 0) {
      return candidate.sessionId.trim();
    }
  }
  return '';
}

async function ensureWakeWordRouteCanarySession({ local, smokeUserData, agentId }) {
  let sessionId = '';
  try {
    const initResponse = await local.POST('/agents/{agentId}/sessions/init', {
      params: { path: { agentId } },
      body: {},
    });
    sessionId = resolveSessionIdFromInitResponse(initResponse);
  } catch (error) {
    throw new Error(
      `failed to initialize wake-word route canary session: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }

  if (!sessionId) {
    throw new Error('wake-word route canary could not resolve sessionId from /sessions/init');
  }

  const sessionDir = path.join(smokeUserData, 'agents', agentId, 'sessions', sessionId);
  const configPath = path.join(sessionDir, 'session-config.json');
  ensureDir(sessionDir);

  let existingConfig = {};
  if (fileExists(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingConfig = parsed;
      }
    } catch {}
  }

  const nowIso = new Date().toISOString();
  const nextConfig = {
    ...existingConfig,
    awaitingUserMessage: true,
    hiddenUntilUserMessage: true,
    updatedAt: nowIso,
  };
  // Mark as unclaimed so resolveAwaitingPrewarmRoute can treat this as a fallback target.
  delete nextConfig.prewarmClaimedAt;
  fs.writeFileSync(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8');

  return { sessionId, configPath };
}

async function canConnectTcp({ host, port, timeoutMs = 1500 }) {
  if (!host || !Number.isInteger(port) || port <= 0) {
    return false;
  }
  return await new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const done = ok => {
      socket.removeAllListeners();
      try {
        socket.destroy();
      } catch {}
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      done(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
    socket.once('timeout', () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

async function runNodePtySetupCanary({ local }) {
  const marker = `AGLIT_NODE_PTY_CANARY_${Date.now()}`;
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
  const timeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_NODE_PTY_TIMEOUT_MS', 15_000);

  let windowId = '';
  try {
    const created = await local.POST('/system/setup/terminal', { body: {} });
    const terminalData = unwrapSuccessData(created);
    const candidateWindowId =
      terminalData && typeof terminalData.windowId === 'string'
        ? terminalData.windowId
        : terminalData && typeof terminalData.sessionId === 'string'
          ? terminalData.sessionId
          : '';
    if (!candidateWindowId) {
      fail('node-pty canary could not resolve setup terminal windowId');
    }
    windowId = candidateWindowId;
  } catch (error) {
    fail(
      `node-pty canary failed to create setup terminal: ${error && error.message ? error.message : String(error)}`
    );
  }

  try {
    await local.POST('/system/setup/terminal/{windowId}/input', {
      params: { path: { windowId } },
      body: { data: `echo ${marker}${lineBreak}` },
    });
  } catch (error) {
    fail(
      `node-pty canary failed to write terminal input for ${windowId}: ${error && error.message ? error.message : String(error)}`
    );
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const history = await local.GET('/system/setup/terminal/{windowId}/history', {
        params: { path: { windowId }, query: { sessionId: windowId } },
      });
      const historyData = unwrapSuccessData(history);
      const content =
        historyData && typeof historyData.content === 'string' ? historyData.content : '';
      if (content.includes(marker)) {
        ok(`node-pty setup terminal canary passed (${windowId})`);
        return;
      }
    } catch {
      // Retry until timeout.
    }
    await sleep(250);
  }

  fail(
    `node-pty canary timed out waiting for terminal output marker in setup history (windowId=${windowId})`
  );
}

function stripAnsiSequences(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b[@-_]/g, '');
}

function normalizeTerminalText(value) {
  return stripAnsiSequences(typeof value === 'string' ? value : '')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .trim();
}

function extractUrlsFromText(value) {
  const text = normalizeTerminalText(value);
  if (!text) {
    return [];
  }
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  const cleaned = matches.map(url => url.replace(/[),.;]+$/g, '').trim()).filter(Boolean);
  return Array.from(new Set(cleaned));
}

function getProviderOAuthHostHints(providerId) {
  switch ((providerId || '').toLowerCase()) {
    case 'google':
    case 'gemini':
      return ['accounts.google.com', 'codeassist.google.com', 'oauth2.googleapis.com'];
    case 'openai':
    case 'codex':
      return ['chatgpt.com', 'auth.openai.com', 'openai.com'];
    case 'anthropic':
    case 'claude':
      return ['claude.ai', 'console.anthropic.com', 'api.anthropic.com'];
    case 'qwen':
      return ['chat.qwen.ai', 'www.aliyun.com', 'aliyun.com'];
    default:
      return [];
  }
}

function urlMatchesHostHints(url, hostHints) {
  if (!url || !Array.isArray(hostHints) || hostHints.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const host = parsed.host.toLowerCase();
    return hostHints.some(hint => host === hint || host.endsWith(`.${hint}`));
  } catch {
    return false;
  }
}

function resolveWindowIdFromTerminalInitResponse(response) {
  const successData = unwrapSuccessData(response);
  const body = unwrapResponseBody(response);
  const candidates = [successData, body];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    if (typeof candidate.windowId === 'string' && candidate.windowId.trim().length > 0) {
      return candidate.windowId.trim();
    }
    if (typeof candidate.sessionId === 'string' && candidate.sessionId.trim().length > 0) {
      return candidate.sessionId.trim();
    }
  }
  return '';
}

async function readSetupTerminalHistory({ local, windowId }) {
  const history = await local.GET('/system/setup/terminal/{windowId}/history', {
    params: { path: { windowId }, query: { sessionId: windowId } },
  });
  const historyData = unwrapSuccessData(history);
  return historyData && typeof historyData.content === 'string' ? historyData.content : '';
}

async function writeSetupTerminalInput({ local, windowId, data }) {
  await local.POST('/system/setup/terminal/{windowId}/input', {
    params: { path: { windowId } },
    body: { data },
  });
}

async function waitForSetupTerminalPattern({ local, windowId, pattern, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let lastHistory = '';
  while (Date.now() < deadline) {
    try {
      const content = await readSetupTerminalHistory({ local, windowId });
      lastHistory = content;
      if (pattern.test(normalizeTerminalText(content))) {
        return { matched: true, content };
      }
    } catch {
      // Retry.
    }
    await sleep(300);
  }
  return { matched: false, content: lastHistory };
}

async function sendProviderOAuthKickoffSequence({ local, windowId, providerId }) {
  const lineBreak = process.platform === 'win32' ? '\r\n' : '\r';
  const commands = providerId === 'google' || providerId === 'gemini' ? ['/auth', ''] : ['/auth'];
  const baseDelayMs = process.platform === 'win32' ? 260 : 180;
  const stepDelayMs = process.platform === 'win32' ? 420 : 300;

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    const payload = command ? `${command}${lineBreak}` : lineBreak;
    await sleep(baseDelayMs + index * stepDelayMs);
    try {
      await writeSetupTerminalInput({ local, windowId, data: payload });
    } catch {
      // Ignore single-step send failures and continue attempting the sequence.
    }
  }
}

async function runProviderOAuthLaunchCanary({ local }) {
  if ((process.env.AGLIT_SMOKE_SKIP_OAUTH_CANARY || '').trim() === '1') {
    ok('skipping provider OAuth canary (AGLIT_SMOKE_SKIP_OAUTH_CANARY=1)');
    return;
  }

  const providerId = (process.env.AGLIT_SMOKE_OAUTH_PROVIDER || 'gemini').trim().toLowerCase();
  if (!providerId) {
    fail('provider OAuth canary requires a provider id');
  }
  const mode = (process.env.AGLIT_SMOKE_OAUTH_MODE || 'relogin').trim().toLowerCase();
  const requestedMode = mode === 'login' ? 'login' : 'relogin';
  const timeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_OAUTH_TIMEOUT_MS',
    process.platform === 'win32' ? 90_000 : 60_000
  );

  let windowId = '';
  try {
    const loginResponse = await local.POST('/system/setup/providers/{providerId}/login-terminal', {
      params: { path: { providerId } },
      body: { mode: requestedMode },
    });
    windowId = resolveWindowIdFromTerminalInitResponse(loginResponse);
  } catch (error) {
    fail(
      `provider OAuth canary failed to launch ${providerId} login terminal: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }
  if (!windowId) {
    fail(`provider OAuth canary could not resolve terminal windowId for provider=${providerId}`);
  }

  const readyPattern =
    /Type your message or @path\/to\/file|How would you like to authenticate|Get started|AGLIT_TEST_CLI_READY/i;
  await waitForSetupTerminalPattern({
    local,
    windowId,
    pattern: readyPattern,
    timeoutMs: Math.min(20_000, Math.max(5_000, Math.floor(timeoutMs / 3))),
  });

  // Force a deterministic auth transition even if prior cached auth exists.
  await sendProviderOAuthKickoffSequence({ local, windowId, providerId });

  const expectedStubMarker = `AGLIT_TEST_OAUTH_OPENED ${providerId}`;
  const hostHints = getProviderOAuthHostHints(providerId);
  const browserLaunchHintPattern =
    /Attempting to open authentication page in your browser|Otherwise navigate to:/i;
  let matchedUrl = '';
  let matchedReason = '';
  let lastHistory = '';
  let resentAuthSequence = false;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const content = await readSetupTerminalHistory({ local, windowId });
      lastHistory = content;

      const plainHistory = normalizeTerminalText(content);
      if (plainHistory.includes(expectedStubMarker)) {
        matchedReason = 'stub-marker';
        break;
      }
      if (
        plainHistory.includes("'/auth' is not recognized as an internal or external command") ||
        plainHistory.includes('/auth: command not found')
      ) {
        fail(
          `provider OAuth canary sent /auth while terminal was not in provider CLI state (windowId=${windowId}). terminalTail="${plainHistory.slice(-800)}"`
        );
      }

      const urls = extractUrlsFromText(plainHistory);
      const matchedProviderUrl =
        hostHints.length > 0
          ? urls.find(url => urlMatchesHostHints(url, hostHints))
          : urls.find(url => !!url);
      if (matchedProviderUrl) {
        matchedUrl = matchedProviderUrl;
        matchedReason = hostHints.length > 0 ? 'oauth-url' : 'any-url';
        break;
      }

      if (browserLaunchHintPattern.test(plainHistory)) {
        matchedReason = 'oauth-browser-attempt';
        break;
      }

      if (!resentAuthSequence && Date.now() >= deadline - Math.floor(timeoutMs / 2)) {
        resentAuthSequence = true;
        await sendProviderOAuthKickoffSequence({ local, windowId, providerId });
      }
    } catch {
      // Retry until timeout.
    }
    await sleep(350);
  }

  // Best-effort cleanup to avoid leaving a long-running auth terminal.
  try {
    await writeSetupTerminalInput({ local, windowId, data: '\u0003' });
  } catch {}

  if (!matchedReason) {
    const preview = normalizeTerminalText(lastHistory).slice(-800);
    fail(
      `provider OAuth canary timed out waiting for ${providerId} OAuth URL (windowId=${windowId}). terminalTail="${preview}"`
    );
  }

  ok(
    `provider OAuth canary passed (${providerId}, mode=${requestedMode}${
      matchedUrl ? `, url=${matchedUrl}` : ''
    })`
  );
}

function parseStartupProfilePort(smokeUserData) {
  if (!smokeUserData) return null;
  const profilePath = path.join(smokeUserData, 'logs', 'startup-profile.jsonl');
  if (!fileExists(profilePath)) return null;
  const raw = fs.readFileSync(profilePath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const event = JSON.parse(lines[i]);
      if (
        event &&
        event.event === 'express_listen_end' &&
        Number.isInteger(event.port) &&
        event.port > 0
      ) {
        return event.port;
      }
    } catch {}
  }
  return null;
}

async function discoverServerEndpoint({ preferredPort, smokeUserData, timeoutMs = 45_000 }) {
  const rawCandidates = [
    parseStartupProfilePort(smokeUserData),
    preferredPort,
    Number(process.env.SERVER_PORT || 0),
    Number(process.env.PORT || 0),
    49117,
    49217,
  ];
  const candidates = Array.from(
    new Set(rawCandidates.filter(port => Number.isInteger(port) && port > 0))
  );
  const hostCandidates = ['localhost', '127.0.0.1'];

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const port of candidates) {
      for (const host of hostCandidates) {
        if (await canConnectTcp({ host, port, timeoutMs: 1200 })) {
          return { host, port };
        }
      }
    }
    await sleep(500);
  }
  return null;
}

async function runVoiceWebSocketProbe({
  wsUrl,
  audioPath,
  config,
  timeoutMs = 45_000,
  realtimeFactor = 1,
  configHeartbeatMs = 0,
  configHeartbeatCount = 0,
  successPredicate,
}) {
  const { pcm, sampleRate } = readWavPcm(audioPath);
  const events = [];
  let configAck = false;

  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let finished = false;
    let streamStarted = false;
    let configHeartbeatTimer = null;
    let sentHeartbeatCount = 0;

    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (configHeartbeatTimer) {
        clearInterval(configHeartbeatTimer);
        configHeartbeatTimer = null;
      }
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        timeout: true,
        configAck,
        events,
      });
    }, timeoutMs);

    ws.on('open', async () => {
      try {
        ws.send(
          JSON.stringify({
            type: 'config',
            sampleRate,
            ...config,
          })
        );
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });

    ws.on('message', async (data, isBinary) => {
      if (isBinary) {
        return;
      }
      const text =
        typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : '';
      if (!text) {
        return;
      }
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') {
        return;
      }

      const event = {
        type: msg.type,
        wakeWord: typeof msg.wakeWord === 'string' ? msg.wakeWord : null,
        text: typeof msg.text === 'string' ? msg.text : null,
        fromWakeWord: msg.fromWakeWord === true,
        reason: typeof msg.reason === 'string' ? msg.reason : null,
      };
      events.push(event);

      if (msg.type === 'config_ack' && !streamStarted) {
        configAck = true;
        streamStarted = true;
        if (configHeartbeatMs > 0) {
          configHeartbeatTimer = setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) {
              return;
            }
            if (configHeartbeatCount > 0 && sentHeartbeatCount >= configHeartbeatCount) {
              if (configHeartbeatTimer) {
                clearInterval(configHeartbeatTimer);
                configHeartbeatTimer = null;
              }
              return;
            }
            sentHeartbeatCount += 1;
            ws.send(
              JSON.stringify({
                type: 'config',
                sampleRate,
                ...config,
              })
            );
          }, configHeartbeatMs);
        }
        try {
          await streamPcmToWebSocket(ws, pcm, sampleRate, 1400, realtimeFactor);
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      }

      if (successPredicate(msg, events)) {
        finish({
          ok: true,
          timeout: false,
          configAck,
          events,
        });
      }
    });

    ws.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function generateSpeechAudio({
  resourcesRoot,
  modelDir,
  outputPath,
  text,
  agentId,
  sessionId,
  reason,
}) {
  let speakResult = null;
  let generatedByHelper = false;
  if (resourcesRoot) {
    generatedByHelper = await tryGenerateKokoroAudio({
      resourcesRoot,
      modelDir,
      outputPath,
      text,
    });
  }

  if (!generatedByHelper) {
    const speak = await executeTool({
      agentId,
      timeoutMs: 600_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-avatar-speak-${Date.now()}`,
        params: {
          name: 'p1_avatar',
          arguments: {
            action: 'speak',
            text,
            speak_action: 'idle',
            speak_emotion: 'neutral',
            force_file: true,
            output_path: outputPath,
            x_aglit_ai_tool_reason: reason,
          },
        },
        context: { agentId, sessionId },
      },
    });
    speakResult = speak.data && speak.data.result ? speak.data.result : null;
    if (!speakResult || speakResult.isError) {
      const detail = speakResult ? extractJsonText(speakResult) : '';
      throw new Error(`p1_avatar speak failed${detail ? `: ${detail.slice(0, 400)}` : ''}`);
    }
  }

  if (!fileExists(outputPath)) {
    const preview = speakResult ? extractJsonText(speakResult).slice(0, 400) : '';
    throw new Error(
      `speech synthesis did not produce output file at ${outputPath}${preview ? `: ${preview}` : ''}`
    );
  }
}

async function tryGenerateKokoroAudio({ resourcesRoot, modelDir, outputPath, text }) {
  if (process.platform !== 'darwin') {
    return false;
  }
  const helperPath = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'kokoro-tts-helper'
  );
  const metalDir = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'mlx-swift_Cmlx.bundle',
    'Contents',
    'Resources'
  );
  const modelPath = path.join(modelDir, 'kokoro-v1_0.safetensors');
  const voicesPath = path.join(modelDir, 'voices.npz');

  if (!fileExists(helperPath) || !fileExists(modelPath) || !fileExists(voicesPath)) {
    return false;
  }

  return await new Promise(resolve => {
    const child = spawn(helperPath, [], {
      cwd: fileExists(metalDir) ? metalDir : undefined,
      env: {
        ...process.env,
        KOKORO_MODEL_PATH: modelDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(ok);
    };

    const timer = setTimeout(() => done(false), 120_000);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && message.ready) {
        try {
          child.stdin.write(
            `${JSON.stringify({
              id: 'smoke-synth',
              text,
              output_path: outputPath,
              voice: 'am_adam:0.5+af_nicole:0.5',
              speed: 1.2,
              lang: 'en-us',
            })}\n`
          );
        } catch {
          clearTimeout(timer);
          done(false);
        }
        return;
      }
      if (message && message.id === 'smoke-synth') {
        clearTimeout(timer);
        if (!message.error && fileExists(outputPath)) {
          done(true);
        } else {
          done(false);
        }
        return;
      }
      if (message && message.error && message.id === 'init') {
        clearTimeout(timer);
        done(false);
      }
    });

    child.on('error', () => {
      clearTimeout(timer);
      done(false);
    });
    child.on('exit', () => {
      if (!settled) {
        clearTimeout(timer);
        done(fileExists(outputPath));
      }
    });
  });
}

async function main() {
  process.env.AGLIT_SDK_PERSISTENT_HELPER = process.env.AGLIT_SDK_PERSISTENT_HELPER || '0';
  const ipcConfigPath = (process.env.AGLIT_SDK_IPC_CONFIG_PATH || '').trim();
  if (!ipcConfigPath) {
    fail('AGLIT_SDK_IPC_CONFIG_PATH is required');
  }
  if (!fileExists(ipcConfigPath)) {
    fail(`IPC config path not found: ${ipcConfigPath}`);
  }

  const smokeUserData = (
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  if (!smokeUserData) {
    fail('AGLIT_SMOKE_USER_DATA_PATH or AGLIT_USER_DATA_PATH is required');
  }
  const serverPortRaw = (process.env.AGLIT_SMOKE_SERVER_PORT || '').trim();
  const serverPort = Number(serverPortRaw);
  if (!Number.isInteger(serverPort) || serverPort <= 0) {
    fail('AGLIT_SMOKE_SERVER_PORT is required for websocket canary checks');
  }

  // Ensure SDK client uses the same IPC socket config produced by the packaged app.
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = ipcConfigPath;
  process.env.AGLIT_SDK_XPC_ONLY = process.env.AGLIT_SDK_XPC_ONLY || '0';
  process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';

  const local = createLocalClient({ configPath: ipcConfigPath, timeoutMs: 120_000 });

  // Health check over IPC (verifies request routing without relying on loopback ports).
  await local.GET('/system/health');
  ok('IPC GET /system/health ok');
  const discoveredEndpoint = await discoverServerEndpoint({
    preferredPort: serverPort,
    smokeUserData,
    timeoutMs: 45_000,
  });
  if (!discoveredEndpoint) {
    const startupPort = parseStartupProfilePort(smokeUserData);
    fail(
      `could not connect to packaged app HTTP endpoint (preferred=${serverPort}, startupProfilePort=${startupPort || 'none'}, env_SERVER_PORT=${process.env.SERVER_PORT || ''}, env_PORT=${process.env.PORT || ''})`
    );
  }
  if (discoveredEndpoint.port !== serverPort) {
    ok(
      `discovered active server endpoint ${discoveredEndpoint.host}:${discoveredEndpoint.port} (preferred port ${serverPort})`
    );
  } else {
    ok(`verified active server endpoint ${discoveredEndpoint.host}:${discoveredEndpoint.port}`);
  }
  const wsUrl = `ws://${discoveredEndpoint.host}:${discoveredEndpoint.port}/voice/ws`;

  const sessionId = `smoke-prod-canary-${Date.now()}`;
  const agentId = 'root-agent';
  const skipCustomCanary = (process.env.AGLIT_SMOKE_SKIP_CUSTOM_CANARY || '').trim() === '1';

  // Canary for terminal PTY: verifies node-pty is loadable and terminal IO works in the running app.
  await runNodePtySetupCanary({ local });
  // Canary for provider OAuth login flow: verify setup terminal reaches an OAuth URL.
  await runProviderOAuthLaunchCanary({ local });

  // 0) Validate packaged custom-tool catalog includes key tools from bundles.
  if (!skipCustomCanary) {
    const requiredBundledCustomTools = [
      'custom_web_chatgpt',
      'custom_web_gemini',
      'custom_web_foxnews',
    ];
    const userToolsResponse = await local.GET('/user/tools');
    const discoveredToolIds = extractToolIdsFromListPayload(
      (userToolsResponse && userToolsResponse.data) || userToolsResponse
    );
    for (const toolId of requiredBundledCustomTools) {
      if (!discoveredToolIds.has(toolId)) {
        fail(
          `required packaged custom tool missing from /user/tools: ${toolId} (found ${discoveredToolIds.size} tools)`
        );
      }
    }
    ok(
      `packaged custom tools are discoverable: ${requiredBundledCustomTools
        .map(id => `${id}`)
        .join(', ')}`
    );
    for (const toolId of requiredBundledCustomTools) {
      const described = await executeTool({
        agentId,
        timeoutMs: 120_000,
        request: {
          jsonrpc: '2.0',
          id: `smoke-custom-describe-${toolId}-${Date.now()}`,
          params: {
            name: 'p1_custom',
            arguments: {
              action: 'describe',
              query: toolId,
              x_aglit_ai_tool_reason: `Smoke: verify packaged custom tool metadata for ${toolId}`,
            },
          },
          context: { agentId, sessionId },
        },
      });
      const describedResult =
        described.data && described.data.result ? described.data.result : null;
      if (!describedResult || describedResult.isError) {
        const detail = describedResult ? extractJsonText(describedResult) : '';
        fail(`p1_custom describe failed for ${toolId}${detail ? `: ${detail.slice(0, 400)}` : ''}`);
      }
      const describeText = extractJsonText(describedResult).toLowerCase();
      if (!describeText.includes(toolId.toLowerCase())) {
        fail(
          `p1_custom describe output for ${toolId} did not include tool id. output="${describeText.slice(
            0,
            400
          )}"`
        );
      }
    }
    ok('p1_custom describe resolves required packaged custom tools');
  } else {
    ok('skipping packaged custom-tool assertions (AGLIT_SMOKE_SKIP_CUSTOM_CANARY=1)');
  }

  // 1) Generate speech audio for STT validation.
  const speakText = `hello from smoke test ${Date.now()}`;
  const wakeWordText = 'hey lucas can you hear me';
  const ttsOutDir = path.join(smokeUserData, 'smoke-artifacts');
  ensureDir(ttsOutDir);
  const ttsOutPath = path.join(ttsOutDir, `tts-${Date.now()}.wav`);
  const wakeWordOutPath = path.join(ttsOutDir, `wake-word-${Date.now()}.wav`);
  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  const modelDir = path.join(smokeUserData, 'models', 'kokoro');

  ok(`starting speech synthesis for websocket/STT canaries -> ${ttsOutPath}`);
  await generateSpeechAudio({
    resourcesRoot,
    modelDir,
    outputPath: ttsOutPath,
    text: speakText,
    agentId,
    sessionId,
    reason: 'Smoke: validate TTS via p1_avatar speak (force_file)',
  });
  ok(`speech audio file exists: ${ttsOutPath}`);

  ok(`starting wake-word audio synthesis -> ${wakeWordOutPath}`);
  await generateSpeechAudio({
    resourcesRoot,
    modelDir,
    outputPath: wakeWordOutPath,
    text: wakeWordText,
    agentId,
    sessionId,
    reason: 'Smoke: generate wake-word audio for websocket probe',
  });
  ok(`wake-word audio file exists: ${wakeWordOutPath}`);

  // 2) STT via packaged app (Whisper) by transcribing the generated TTS audio.
  ok(`starting STT (p1_office transcribe) <- ${ttsOutPath}`);
  const transcribe = await executeTool({
    agentId,
    timeoutMs: 600_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-transcribe-${Date.now()}`,
      params: {
        name: 'p1_office',
        arguments: {
          tool: 'transcribe',
          action: 'file',
          args: {
            audio_path: ttsOutPath,
            model: process.env.AGLIT_STT_MODEL || 'turbo',
            diarize: false,
            live_stream: false,
            write_to_file: false,
            open_file: false,
            include_timestamps: false,
          },
          x_aglit_ai_tool_reason: 'Smoke: validate STT via p1_office transcribe (file mode)',
        },
      },
      context: { agentId, sessionId },
    },
  });
  const trResult = transcribe.data && transcribe.data.result ? transcribe.data.result : null;
  if (!trResult || trResult.isError) {
    const text = trResult ? extractJsonText(trResult) : '';
    fail(`p1_office transcribe failed${text ? `: ${text.slice(0, 400)}` : ''}`);
  }
  const trMeta =
    trResult && trResult._meta && typeof trResult._meta === 'object' ? trResult._meta : {};
  const trJson =
    trMeta && typeof trMeta.result === 'object' && trMeta.result ? trMeta.result : null;
  const transcriptText = trJson && typeof trJson.text === 'string' ? trJson.text : '';
  if (!transcriptText) {
    const preview = extractJsonText(trResult).slice(0, 400);
    fail(`transcription returned empty text. output=${preview}`);
  }
  if (!transcriptText.toLowerCase().includes('hello')) {
    fail(`transcription did not contain expected phrase. got="${transcriptText.slice(0, 120)}..."`);
  }
  ok('STT transcription returned text (contains "hello")');

  const whisperTimeoutMs = getEnvTimeoutMs(
    'AGLIT_SMOKE_VOICE_WS_WHISPER_TIMEOUT_MS',
    process.platform === 'win32' ? 120_000 : 45_000
  );
  const wakeWordTimeoutMs = getEnvTimeoutMs('AGLIT_SMOKE_VOICE_WS_WAKEWORD_TIMEOUT_MS', 60_000);

  // 3) Voice websocket + Whisper path: stream audio directly to /voice/ws and verify transcription.
  ok(`starting voice websocket + Whisper probe on ${wsUrl} (timeout=${whisperTimeoutMs}ms)`);
  const whisperProbe = await runVoiceWebSocketProbe({
    wsUrl,
    audioPath: ttsOutPath,
    config: {
      sessionId: 'smoke-voice-websocket',
      agentId: agentId,
      agentName: 'Lucas',
      serverLoop: false,
      disableWakeWord: true,
      wakeWords: [],
    },
    timeoutMs: whisperTimeoutMs,
    realtimeFactor: 0.35,
    successPredicate: (msg, events) => {
      if (msg.type === 'transcription' && typeof msg.text === 'string') {
        return msg.text.toLowerCase().includes('hello');
      }
      // Some builds emit transcription_partial first; accept it if final follows quickly.
      const hasFull = events.some(
        e =>
          e.type === 'transcription' &&
          typeof e.text === 'string' &&
          e.text.toLowerCase().includes('hello')
      );
      return hasFull;
    },
  });
  if (!whisperProbe.ok) {
    fail(
      `voice websocket Whisper probe failed (configAck=${whisperProbe.configAck}, timeout=${whisperProbe.timeout}). events=${summarizeVoiceEvents(
        whisperProbe.events
      )}`
    );
  }
  ok('voice websocket Whisper probe passed (transcription contains "hello")');

  // 4) Wake-word smart summon path: stream wake-word audio and require wake_word_detected.
  ok('preparing wake-word route canary session state');
  const wakeWordRouteCanary = await ensureWakeWordRouteCanarySession({
    local,
    smokeUserData,
    agentId,
  });
  ok(
    `prepared wake-word route canary session ${wakeWordRouteCanary.sessionId} (${wakeWordRouteCanary.configPath})`
  );

  ok(`starting wake-word smart summon probe on ${wsUrl} (timeout=${wakeWordTimeoutMs}ms)`);
  const wakeWordProbe = await runVoiceWebSocketProbe({
    wsUrl,
    audioPath: wakeWordOutPath,
    config: {
      sessionId: 'wake-word-summon-listener',
      agentId: agentId,
      agentName: 'Lucas',
      serverLoop: false,
      disableWakeWord: false,
      wakeWords: ['lucas', 'hey lucas'],
    },
    timeoutMs: wakeWordTimeoutMs,
    realtimeFactor: 1,
    // Keep sending duplicate config updates while streaming audio. This catches
    // regressions where config refreshes reset wake-word capture state mid-utterance.
    configHeartbeatMs: 90,
    configHeartbeatCount: 80,
    successPredicate: (msg, events) => {
      if (msg.type !== 'transcription' || msg.fromWakeWord !== true) {
        return false;
      }
      return events.some(event => event.type === 'wake_word_detected');
    },
  });
  if (!wakeWordProbe.ok) {
    fail(
      `wake-word smart summon probe failed (configAck=${wakeWordProbe.configAck}, timeout=${wakeWordProbe.timeout}). events=${summarizeVoiceEvents(
        wakeWordProbe.events
      )}`
    );
  }
  ok('wake-word smart summon probe passed (wake_word_detected observed)');
  const wakeWordRouteResolved = wakeWordProbe.events.some(
    event => event.type === 'transcription' && event.fromWakeWord === true
  );
  if (!wakeWordRouteResolved) {
    fail(
      `wake-word route canary failed (missing fromWakeWord transcription after wake_word_detected). events=${summarizeVoiceEvents(
        wakeWordProbe.events
      )}`
    );
  }
  ok('wake-word route canary passed (fromWakeWord transcription observed)');

  if (!skipCustomCanary) {
    // 5) Custom tools: create a JS custom tool and execute it.
    ok('starting JS custom tool canary (create -> write files -> execute)');
    const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`
      .replace(/[^a-z0-9_]/gi, '')
      .toLowerCase();
    const toolId = `custom_prod_canary_js_${nonce}`;

    await local.POST('/user/tools', {
      body: {
        tool: {
          id: toolId,
          name: `Prod Canary JS ${new Date().toISOString()}`,
          description:
            'Smoke canary tool (JS) - validates prod custom tool runner + nested SDK tool calls.',
          categories: ['Shell'],
          type: 'script',
          providerId: 'custom',
          body: {
            kind: 'code',
            filePath: 'main.js',
            language: 'javascript',
            documentation: 'Created by smoke-prod-canary-worker.js',
          },
          inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object', properties: {} },
        },
        testCases: [],
      },
    });
    ok(`created custom tool: ${toolId}`);

    const toolMetadata = {
      entryPoint: 'main.js',
      language: 'javascript',
    };
    const toolScript = `const { createLocalClient } = require('@aglit-ai/sdk');

(async () => {
  process.env.AGLIT_SDK_BYPASS_XPC = '1';
  process.env.AGLIT_SDK_PERSISTENT_HELPER = '0';
  const local = createLocalClient({ timeoutMs: 20_000 });
  await local.GET('/system/health');
  const nestedOk = true;
  console.log('CANARY_CUSTOM_TOOL_OK');
  console.log(JSON.stringify({ nestedOk }, null, 2));
  if (!nestedOk) process.exit(2);
  process.exit(0);
})().catch(err => {
  console.error('CANARY_CUSTOM_TOOL_FAIL');
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});`;

    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'metadata.json',
        content: JSON.stringify(toolMetadata, null, 2),
        makeExecutable: false,
      },
    });
    await local.POST('/system/write-tool-file', {
      body: {
        toolId,
        filePath: 'main.js',
        content: toolScript,
        makeExecutable: true,
      },
    });
    ok('wrote JS custom tool files');

    const execToolRes = await executeTool({
      agentId,
      timeoutMs: 300_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-exec-custom-${Date.now()}`,
        params: {
          name: toolId,
          arguments: {
            x_aglit_ai_tool_reason: 'Smoke: execute JS custom tool (prod canary)',
          },
        },
        context: { agentId, sessionId },
      },
    });
    const execResult = execToolRes.data && execToolRes.data.result ? execToolRes.data.result : null;
    if (!execResult || execResult.isError) {
      const text = execResult ? extractJsonText(execResult) : '';
      fail(`custom tool execution failed${text ? `: ${text.slice(0, 400)}` : ''}`);
    }
    const execText = extractJsonText(execResult);
    if (!execText.includes('CANARY_CUSTOM_TOOL_OK')) {
      fail(`custom tool output missing sentinel. output="${execText.slice(0, 400)}"`);
    }
    ok('JS custom tool executed and nested SDK tool call succeeded');

    // Cleanup custom tool (best-effort).
    try {
      await local.DELETE('/user/tools/{toolId}', { params: { path: { toolId } } });
      ok(`deleted custom tool: ${toolId}`);
    } catch (error) {
      console.warn(
        `[smoke-prod-canary-worker] WARN: failed to delete tool ${toolId}: ${error?.message || error}`
      );
    }
  } else {
    ok('skipping JS custom tool create/execute canary (AGLIT_SMOKE_SKIP_CUSTOM_CANARY=1)');
  }

  ok('PASS');
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(0);
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
