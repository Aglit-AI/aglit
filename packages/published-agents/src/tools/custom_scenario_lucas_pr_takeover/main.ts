#!/usr/bin/env -S npx ts-node
import fs from 'node:fs';
import path from 'node:path';
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const withTimeout = async <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const parseJsonObject = (raw: string | undefined): Record<string, unknown> => {
  if (!raw || !raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const readString = (
  value: unknown,
  fallback: string,
  opts?: { trim?: boolean; maxLength?: number }
): string => {
  if (typeof value !== 'string') {
    return fallback;
  }
  const shouldTrim = opts?.trim ?? true;
  const text = shouldTrim ? value.trim() : value;
  if (!text) {
    return fallback;
  }
  const maxLength = opts?.maxLength;
  if (typeof maxLength === 'number' && maxLength > 0 && text.length > maxLength) {
    return text.slice(0, maxLength);
  }
  return text;
};

const readNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(max, Math.max(min, value));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  }
  return fallback;
};

const readFloat = (value: unknown, fallback: number, min: number, max: number): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(max, Math.max(min, value));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  }
  return fallback;
};

const readBoolean = (value: unknown, fallback: boolean): boolean => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
  }
  return fallback;
};

const sanitizeForFile = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '-');

const parsedContext = parseJsonObject(process.env.CONTEXT);

const scenarioSessionId = (() => {
  const envCandidates = [
    process.env.SESSION_ID,
    process.env.SESSION,
    process.env.CONTEXT_SESSION_ID,
  ];
  for (const candidate of envCandidates) {
    if (candidate && candidate.trim()) {
      return candidate.trim();
    }
  }
  const fromContext = parsedContext.sessionId;
  if (typeof fromContext === 'string' && fromContext.trim()) {
    return fromContext.trim();
  }
  return `scenario-lucas-pr-takeover-${Date.now()}`;
})();

const serverPort =
  process.env.SERVER_PORT ||
  process.env.PORT ||
  process.env.AGLIT_SERVER_PORT ||
  process.env.AGLIT_DESKTOP_SERVER_PORT ||
  '49217';
const baseHost = process.env.AGLIT_HOST || '[::1]';
const candidateBaseUrls = [
  process.env.AGLIT_DESKTOP_BASE_URL,
  process.env.AGLIT_BASE_URL,
  process.env.AGLIT_API_URL,
  `http://${baseHost}:${serverPort}`,
  `http://127.0.0.1:${serverPort}`,
  `http://localhost:${serverPort}`,
  serverPort !== '49117' ? `http://${baseHost}:49117` : null,
  serverPort !== '49117' ? 'http://127.0.0.1:49117' : null,
  serverPort !== '49117' ? 'http://localhost:49117' : null,
].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

const critiqueLine = readString(
  process.env.INTRO_CRITIQUE || parsedContext.introCritique,
  "This is the problem with engineering teams right now. People vibe code without tests, pile logic into giant files, and sometimes an agent can nuke the whole repo. That's release-day chaos.",
  { maxLength: 420 }
);

const userCutoffLine = readString(
  process.env.USER_CUTOFF_LINE || parsedContext.userCutoffLine,
  'Shut up Lucas, just finish this PR for me.',
  { maxLength: 220 }
);

const takeoverLine = readString(
  process.env.TAKEOVER_LINE || parsedContext.takeoverLine,
  "Copy that. I'm taking over, shrinking the giant file, adding test coverage, and shipping this PR cleanly.",
  { maxLength: 320 }
);

const codexLine = readString(
  process.env.CODEX_LINE || parsedContext.codexLine,
  'For this kind of large refactor, I use Codex to keep changes structured, readable, and test-safe.',
  { maxLength: 320 }
);

const demoRoot = readString(
  process.env.DEMO_ROOT || parsedContext.demoRoot,
  path.join('/tmp', 'lucas-pr-takeover-demo'),
  { trim: false, maxLength: 260 }
);

const recordDisplay = readNumber(
  process.env.RECORD_DISPLAY || parsedContext.recordDisplay,
  1,
  1,
  4
);

const overlayModeRaw = readString(process.env.OVERLAY_MODE || parsedContext.overlayMode, 'voice', {
  maxLength: 16,
}).toLowerCase();
const overlayMode: 'voice' | 'text' = overlayModeRaw === 'voice' ? 'voice' : 'text';

const enableVoiceLoop = readBoolean(
  process.env.ENABLE_VOICE_LOOP || parsedContext.enableVoiceLoop,
  false
);

const speakWithPlayback = readBoolean(
  process.env.SPEAK_WITH_PLAYBACK || parsedContext.speakWithPlayback,
  true
);
const captureSpeakerAudio = readBoolean(
  process.env.CAPTURE_SPEAKER_AUDIO || parsedContext.captureSpeakerAudio,
  true
);
const captureMicrophoneAudio = readBoolean(
  process.env.CAPTURE_MICROPHONE_AUDIO || parsedContext.captureMicrophoneAudio,
  false
);

const timelineSpeed = readFloat(
  process.env.TIMELINE_SPEED || parsedContext.timelineSpeed,
  1,
  0.25,
  4
);
const timelineOffsetMs = readNumber(
  process.env.TIMELINE_OFFSET_MS || parsedContext.timelineOffsetMs,
  0,
  0,
  30000
);
const timelineLogDir = readString(
  process.env.TIMELINE_LOG_DIR || parsedContext.timelineLogDir,
  '/tmp',
  { trim: false, maxLength: 260 }
);

type TimelineCue = {
  id: string;
  atMs: number;
  description: string;
  run: () => Promise<void>;
};

type TimelineEntry = {
  id: string;
  description: string;
  targetMs: number;
  scheduledMs: number;
  startedMs: number;
  finishedMs: number;
  lateByMs: number;
  status: 'ok' | 'error';
  error?: string;
};

type ScenarioState = {
  terminalId?: string;
};

const extractErrorMessage = (raw: any): string => {
  const root = raw?.data || raw;
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      parts.push(value.trim());
    }
  };

  push(root?.error?.message);
  push(raw?.error?.message);
  push(root?.result?.error);

  const content = Array.isArray(root?.content) ? root.content : [];
  for (const entry of content) {
    push(entry?.text);
    push(entry?.message);
  }

  return parts.join(' | ') || 'Tool execution returned isError=true';
};

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `scenario-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const request: any = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name,
      arguments: {
        reason,
        ...args,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: { agentId, sessionId: scenarioSessionId, userHidden: false },
    _meta: {
      sessionId: scenarioSessionId,
      conversationSessionId: scenarioSessionId,
      stream: false,
      source: 'scenario',
      hiddenFromConversation: false,
    },
  };

  let lastError: unknown;
  for (const baseUrl of candidateBaseUrls) {
    try {
      const response = await execTool({
        baseUrl,
        agentId,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        request,
      });
      const responseAny = response as any;
      const root = responseAny?.data || responseAny;
      if (root?.isError === true || responseAny?.isError === true) {
        throw new Error(`${name} failed: ${extractErrorMessage(response)}`);
      }
      return response;
    } catch (error) {
      lastError = error;
      console.warn(
        `[lucas_pr_takeover] ${name} failed via ${baseUrl}:`,
        (error as Error)?.message || error
      );
    }
  }

  throw lastError || new Error(`No base URL succeeded for ${name}`);
}

const extractToolResult = (raw: any): any => {
  const root = raw?.data || raw;
  return root?.result || root?.results || root?.content || root;
};

const extractWindowId = (raw: any): string | undefined => {
  const candidates = [
    raw?.windowId,
    raw?.browserId,
    raw?.id,
    raw?._meta?.windowId,
    raw?.metadata?.windowId,
    raw?.data?.windowId,
    raw?.data?._meta?.windowId,
    raw?.data?.metadata?.windowId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }

  const data = extractToolResult(raw);
  if (data) {
    const direct = [data.windowId, data.browserId, data.id];
    for (const candidate of direct) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
  }

  const textBlocks: string[] = [];
  const collectText = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      textBlocks.push(value);
    }
  };

  collectText(raw?.result?.message);
  collectText(raw?.result?.text);
  collectText(raw?.data?.result?.message);
  collectText(raw?.data?.result?.text);

  const content = Array.isArray(raw?.content)
    ? raw.content
    : Array.isArray(raw?.data?.content)
      ? raw.data.content
      : [];
  for (const entry of content) {
    collectText(entry?.text);
    collectText(entry?.value);
    collectText(entry?.message);
  }

  for (const text of textBlocks) {
    const match =
      text.match(/"windowId"\s*:\s*"([^"]+)"/i) || text.match(/windowId\s*[:=]\s*([^\s,}]+)/i);
    if (match && typeof match[1] === 'string' && match[1].trim()) {
      return match[1].trim().replace(/^"|"$/g, '');
    }
  }

  try {
    const serialized = JSON.stringify(raw);
    const match = serialized.match(/"windowId"\s*:\s*"([^"]+)"/i);
    if (match && typeof match[1] === 'string' && match[1].trim()) {
      return match[1].trim();
    }
  } catch {
    // ignore JSON stringify issues
  }

  return undefined;
};

const extractFilePath = (raw: any): string | undefined => {
  const root = raw?.data || raw;
  if (typeof root?.metadata?.recordingPath === 'string' && root.metadata.recordingPath.trim()) {
    return root.metadata.recordingPath;
  }
  if (typeof root?._meta?.recordingPath === 'string' && root._meta.recordingPath.trim()) {
    return root._meta.recordingPath;
  }
  if (
    typeof root?._meta?.data?.recordingPath === 'string' &&
    root._meta.data.recordingPath.trim()
  ) {
    return root._meta.data.recordingPath;
  }
  if (typeof root?.filePath === 'string' && root.filePath.trim()) {
    return root.filePath;
  }
  const result = extractToolResult(raw);
  if (typeof result?.recordingPath === 'string' && result.recordingPath.trim()) {
    return result.recordingPath;
  }
  if (typeof result?.filePath === 'string' && result.filePath.trim()) {
    return result.filePath;
  }
  const content = Array.isArray(root?.content) ? root.content : [];
  const resourceLink = content.find(
    (entry: any) =>
      entry &&
      typeof entry === 'object' &&
      entry.type === 'resource_link' &&
      typeof entry.uri === 'string'
  );
  if (typeof resourceLink?.uri === 'string' && resourceLink.uri.trim()) {
    return resourceLink.uri;
  }
  return undefined;
};

const extractAudioPath = (raw: any): string | undefined => {
  const root = raw?.data || raw;
  if (typeof root?.metadata?.audioUrl === 'string' && root.metadata.audioUrl.trim()) {
    return root.metadata.audioUrl;
  }
  if (typeof root?.audioUrl === 'string' && root.audioUrl.trim()) {
    return root.audioUrl;
  }
  const result = extractToolResult(raw);
  if (typeof result?.audioUrl === 'string' && result.audioUrl.trim()) {
    return result.audioUrl;
  }
  const content = Array.isArray(root?.content) ? root.content : [];
  const resourceLink = content.find(
    (entry: any) =>
      entry &&
      typeof entry === 'object' &&
      entry.type === 'resource_link' &&
      typeof entry.uri === 'string' &&
      String(entry.uri).toLowerCase().includes('.wav')
  );
  if (typeof resourceLink?.uri === 'string' && resourceLink.uri.trim()) {
    return resourceLink.uri;
  }
  return undefined;
};

async function speak(text: string, reason: string, pauseMs = 900): Promise<void> {
  let spoken: any;
  const useDirectVoice = overlayMode === 'voice';
  const shouldForceFile = !useDirectVoice && speakWithPlayback;
  try {
    spoken = await withTimeout(
      runTool(
        'p1_avatar',
        {
          action: 'speak',
          text,
          use_cached: true,
          avatarId: 'aglit',
          ...(shouldForceFile ? { force_file: true } : {}),
        },
        reason
      ),
      12000,
      'avatar speak'
    );
  } catch (error) {
    console.warn('[lucas_pr_takeover] speak skipped:', (error as Error)?.message || error);
    await sleep(pauseMs);
    return;
  }

  if (speakWithPlayback && !useDirectVoice) {
    const audioPath = extractAudioPath(spoken);
    if (audioPath) {
      try {
        await withTimeout(
          runTool(
            'p1_system',
            {
              action: 'play_audio',
              path: audioPath,
              copy_to_session: false,
            },
            'Playing deterministic narration audio for timeline cue'
          ),
          8000,
          'play_audio'
        );
      } catch (error) {
        console.warn('[lucas_pr_takeover] play_audio skipped:', (error as Error)?.message || error);
      }
    }
  }

  await sleep(pauseMs);
}

async function setVoiceMode(enabled: boolean): Promise<void> {
  try {
    await runTool(
      'p1_chat',
      {
        action: 'set_voice_mode',
        sessionId: scenarioSessionId,
        agentId,
        voiceMode: enabled,
      },
      enabled
        ? 'Enabling voice mode for interactive overlay'
        : 'Disabling voice mode to prevent open-mic loop during scripted playback'
    );
  } catch (error) {
    console.warn('[lucas_pr_takeover] set_voice_mode skipped:', (error as Error)?.message || error);
  }
}

async function enableOverlay(): Promise<void> {
  const overlayCode = `(async () => {
    const api = window.electronAPI;
    if (!api?.avatarMode?.enable) {
      return { success: false, error: 'electronAPI.avatarMode.enable not available' };
    }
    const enabled = await api.avatarMode.enable(${JSON.stringify(agentId)}, ${JSON.stringify(scenarioSessionId)}, ${JSON.stringify(overlayMode)}, { skipMinimize: true });
    if (enabled?.success && api?.avatarMode?.updateSession) {
      try {
        await api.avatarMode.updateSession(${JSON.stringify(agentId)}, ${JSON.stringify(scenarioSessionId)});
      } catch {}
    }
    if (typeof api?.focusApp === 'function') {
      try { await api.focusApp(); } catch {}
    }
    return enabled;
  })();`;

  try {
    const result = await runTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: overlayCode,
        timeout: 30000,
      },
      'Opening Lucas overlay for scripted timeline playback'
    );
    const payload = extractToolResult(result);
    console.log('[lucas_pr_takeover] overlay result:', JSON.stringify(payload));
  } catch (error) {
    console.warn('[lucas_pr_takeover] overlay enable skipped:', (error as Error)?.message || error);
  }
}

async function disableOverlay(): Promise<void> {
  const disableCode = `(async () => {
    const api = window.electronAPI;
    if (!api?.avatarMode?.disable) {
      return { success: false, error: 'electronAPI.avatarMode.disable not available' };
    }
    return await api.avatarMode.disable(${JSON.stringify(scenarioSessionId)});
  })();`;

  try {
    await runTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: disableCode,
        timeout: 15000,
      },
      'Closing overlay cleanly after scripted capture'
    );
  } catch (error) {
    console.warn(
      '[lucas_pr_takeover] overlay disable skipped:',
      (error as Error)?.message || error
    );
  }
}

async function startRecording(): Promise<void> {
  await runTool(
    'p1_desktop',
    {
      action: 'start_recording',
      sessionId: scenarioSessionId,
      display: recordDisplay,
      captureMicrophoneAudio,
      captureSpeakerAudio,
    },
    'Starting screen recording for timeline scenario'
  );
}

async function stopRecording(): Promise<string | undefined> {
  try {
    const stopResult = await runTool(
      'p1_desktop',
      {
        action: 'stop_recording',
        sessionId: scenarioSessionId,
      },
      'Stopping screen recording and saving timeline demo clip'
    );
    return extractFilePath(stopResult);
  } catch (error) {
    console.warn('[lucas_pr_takeover] stop recording failed:', (error as Error)?.message || error);
    return undefined;
  }
}

async function openTerminal(): Promise<string> {
  const opened = await runTool(
    'p1_terminal',
    { action: 'open' },
    'Opening terminal for timeline-driven PR takeover demo'
  );
  const terminalId = extractWindowId(opened);
  if (!terminalId) {
    throw new Error('Unable to resolve terminal windowId');
  }
  return terminalId;
}

async function runTerminal(
  terminalId: string,
  command: string,
  reason: string,
  pauseMs = 1200
): Promise<void> {
  await runTool(
    'p1_terminal',
    {
      action: 'type',
      windowId: terminalId,
      text: command,
      submit_command: true,
    },
    reason
  );
  await sleep(pauseMs);
}

const scaleTimelineMs = (atMs: number): number => {
  return Math.max(0, Math.round(atMs / timelineSpeed) + timelineOffsetMs);
};

async function runTimeline(cues: TimelineCue[], entries: TimelineEntry[]): Promise<void> {
  const startEpoch = Date.now();
  const sorted = [...cues].sort((a, b) => a.atMs - b.atMs);

  for (const cue of sorted) {
    const scheduledMs = scaleTimelineMs(cue.atMs);
    const elapsedBefore = Date.now() - startEpoch;
    const waitMs = scheduledMs - elapsedBefore;
    if (waitMs > 0) {
      await sleep(waitMs);
    }

    const startedMs = Date.now() - startEpoch;
    const lateByMs = Math.max(0, startedMs - scheduledMs);
    const prefix = `[timeline] cue=${cue.id} target=${cue.atMs}ms scaled=${scheduledMs}ms`;
    console.log(`${prefix} started=${startedMs}ms late=${lateByMs}ms`);

    const entry: TimelineEntry = {
      id: cue.id,
      description: cue.description,
      targetMs: cue.atMs,
      scheduledMs,
      startedMs,
      finishedMs: startedMs,
      lateByMs,
      status: 'ok',
    };

    try {
      await cue.run();
      entry.finishedMs = Date.now() - startEpoch;
      entries.push(entry);
    } catch (error) {
      entry.finishedMs = Date.now() - startEpoch;
      entry.status = 'error';
      entry.error = (error as Error)?.message || String(error);
      entries.push(entry);
      throw error;
    }
  }
}

async function withTerminal(
  state: ScenarioState,
  runner: (terminalId: string) => Promise<void>
): Promise<void> {
  if (!state.terminalId) {
    throw new Error('Timeline attempted terminal action before terminal was opened');
  }
  await runner(state.terminalId);
}

function buildTimelineCues(state: ScenarioState): TimelineCue[] {
  const createMonolith = `cat > monolith.js <<'JS'\nfunction summarizePullRequest(pr) {\n  const files = (pr.files || []).map((file) => String(file).trim().toLowerCase());\n  const touchesHugeFile = files.some((file) => file.length > 36);\n  const hasTests = files.some((file) => file.endsWith('.spec.ts'));\n\n  let score = 0;\n  if (touchesHugeFile) score += 2;\n  if (!hasTests) score += 2;\n\n  const risk = score >= 3 ? 'high' : score >= 1 ? 'medium' : 'low';\n  return { risk, score, hasTests, fileCount: files.length };\n}\n\nmodule.exports = { summarizePullRequest };\nJS`;

  const createMonolithTest = `cat > monolith.test.js <<'JS'\nconst test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { summarizePullRequest } = require('./monolith');\n\ntest('keeps risk low when tests are present and files are small', () => {\n  const result = summarizePullRequest({\n    files: ['src/router.ts', 'src/router.test.ts'],\n  });\n\n  assert.equal(result.hasTests, true);\n  assert.equal(result.risk, 'low');\n});\nJS`;

  const createNormalize = `mkdir -p src && cat > src/normalize-files.js <<'JS'\nfunction normalizeFiles(files) {\n  return (files || []).map((file) => String(file).trim().toLowerCase());\n}\n\nmodule.exports = { normalizeFiles };\nJS`;

  const createRisk = `cat > src/pr-risk.js <<'JS'\nfunction hasTestCoverage(files) {\n  return files.some((file) => file.includes('.test.') || file.includes('.spec.') || file.includes('__tests__'));\n}\n\nfunction summarizeRisk(files) {\n  const touchesHugeFile = files.some((file) => file.length > 36);\n  const hasTests = hasTestCoverage(files);\n\n  let score = 0;\n  if (touchesHugeFile) score += 2;\n  if (!hasTests) score += 2;\n\n  const risk = score >= 3 ? 'high' : score >= 1 ? 'medium' : 'low';\n  return { risk, score, hasTests, fileCount: files.length };\n}\n\nmodule.exports = { summarizeRisk };\nJS`;

  const createIndex = `cat > index.js <<'JS'\nconst { normalizeFiles } = require('./src/normalize-files');\nconst { summarizeRisk } = require('./src/pr-risk');\n\nfunction summarizePullRequest(pr) {\n  const files = normalizeFiles(pr && Array.isArray(pr.files) ? pr.files : []);\n  return summarizeRisk(files);\n}\n\nmodule.exports = { summarizePullRequest };\nJS`;

  const createRefactoredTest = `cat > index.test.js <<'JS'\nconst test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { summarizePullRequest } = require('./index');\n\ntest('risk stays low when tests are present', () => {\n  const result = summarizePullRequest({\n    files: ['src/router.ts', 'src/router.test.ts'],\n  });\n\n  assert.equal(result.hasTests, true);\n  assert.equal(result.risk, 'low');\n});\n\ntest('missing tests raises risk', () => {\n  const result = summarizePullRequest({\n    files: ['src/router.ts', 'src/huge_feature_file_with_too_many_paths.ts'],\n  });\n\n  assert.equal(result.hasTests, false);\n  assert.equal(result.risk, 'high');\n});\nJS`;

  return [
    {
      id: 'opening-rant',
      atMs: 0,
      description: 'Lucas opening critique line',
      run: () => speak(critiqueLine, 'Timeline cue: opening rant', 900),
    },
    {
      id: 'user-cutoff',
      atMs: 2800,
      description: 'User interruption line',
      run: () => speak(`"${userCutoffLine}"`, 'Timeline cue: user cutoff line', 700),
    },
    {
      id: 'takeover-line',
      atMs: 4700,
      description: 'Lucas takeover line',
      run: () => speak(takeoverLine, 'Timeline cue: takeover line', 900),
    },
    {
      id: 'terminal-open',
      atMs: 6700,
      description: 'Open terminal',
      run: async () => {
        state.terminalId = await openTerminal();
      },
    },
    {
      id: 'prep-workspace',
      atMs: 8200,
      description: 'Prepare isolated demo workspace',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            `mkdir -p "${demoRoot}" && cd "${demoRoot}" && rm -rf ./*`,
            'Timeline cue: prepare workspace'
          )
        );
      },
    },
    {
      id: 'write-monolith',
      atMs: 9800,
      description: 'Create monolith file with bug',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(terminalId, createMonolith, 'Timeline cue: write original monolith file', 900)
        );
      },
    },
    {
      id: 'write-monolith-test',
      atMs: 11400,
      description: 'Create failing regression test',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            createMonolithTest,
            'Timeline cue: write failing regression test',
            900
          )
        );
      },
    },
    {
      id: 'run-failing-test',
      atMs: 13200,
      description: 'Run failing test',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            'node --test monolith.test.js || true',
            'Timeline cue: run failing test',
            2200
          )
        );
      },
    },
    {
      id: 'refactor-intro',
      atMs: 16000,
      description: 'Narrate refactor intention',
      run: () =>
        speak(
          'The regression test failed, so now I will split the giant logic into focused modules and fix test detection.',
          'Timeline cue: refactor narration',
          900
        ),
    },
    {
      id: 'write-normalize-module',
      atMs: 18000,
      description: 'Create normalize module',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(terminalId, createNormalize, 'Timeline cue: create normalize module', 900)
        );
      },
    },
    {
      id: 'write-risk-module',
      atMs: 20000,
      description: 'Create risk module',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(terminalId, createRisk, 'Timeline cue: create risk module', 900)
        );
      },
    },
    {
      id: 'write-index-entry',
      atMs: 22000,
      description: 'Create refactored index entry',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(terminalId, createIndex, 'Timeline cue: write index entry', 900)
        );
      },
    },
    {
      id: 'write-refactored-tests',
      atMs: 24000,
      description: 'Create refactored test file',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            createRefactoredTest,
            'Timeline cue: create refactored tests',
            900
          )
        );
      },
    },
    {
      id: 'run-refactored-tests',
      atMs: 26200,
      description: 'Run passing test suite',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            'node --test index.test.js',
            'Timeline cue: run passing tests',
            2200
          )
        );
      },
    },
    {
      id: 'coverage-echo',
      atMs: 28800,
      description: 'Coverage summary echo',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            'echo "Coverage focus: happy path, regression path, and missing-tests path."',
            'Timeline cue: print coverage summary',
            600
          )
        );
      },
    },
    {
      id: 'codex-echo',
      atMs: 30400,
      description: 'Model choice echo',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(
            terminalId,
            'echo "Model choice: Codex for large-file refactors and maintainable diffs."',
            'Timeline cue: print Codex line in terminal',
            600
          )
        );
      },
    },
    {
      id: 'show-working-dir',
      atMs: 31800,
      description: 'Show workspace path',
      run: async () => {
        await withTerminal(state, terminalId =>
          runTerminal(terminalId, 'pwd', 'Timeline cue: show workspace path', 400)
        );
      },
    },
    {
      id: 'codex-spoken-line',
      atMs: 33400,
      description: 'Spoken Codex positioning line',
      run: () => speak(codexLine, 'Timeline cue: speak Codex line', 900),
    },
    {
      id: 'final-wrap',
      atMs: 36000,
      description: 'Final spoken wrap-up line',
      run: () =>
        speak(
          'PR takeover complete: giant file split, regression covered, tests passing, and recording ready for your editor.',
          'Timeline cue: final wrap-up line',
          1000
        ),
    },
  ];
}

const writeTimelineLog = (
  entries: TimelineEntry[],
  startedAtIso: string,
  finishedAtIso: string,
  recordingPath?: string
): string | undefined => {
  try {
    fs.mkdirSync(timelineLogDir, { recursive: true });
    const filename = `lucas-pr-takeover-timeline-${sanitizeForFile(scenarioSessionId)}-${Date.now()}.json`;
    const fullPath = path.join(timelineLogDir, filename);

    const payload = {
      sessionId: scenarioSessionId,
      agentId,
      startedAt: startedAtIso,
      finishedAt: finishedAtIso,
      timelineSpeed,
      timelineOffsetMs,
      overlayMode,
      enableVoiceLoop,
      speakWithPlayback,
      captureSpeakerAudio,
      captureMicrophoneAudio,
      recordingPath: recordingPath || null,
      entries,
    };

    fs.writeFileSync(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    return fullPath;
  } catch (error) {
    console.warn(
      '[lucas_pr_takeover] failed to write timeline log:',
      (error as Error)?.message || error
    );
    return undefined;
  }
};

async function main() {
  console.log(
    `[lucas_pr_takeover] boot session=${scenarioSessionId} overlay=${overlayMode} voiceLoop=${enableVoiceLoop} speakerAudio=${captureSpeakerAudio}`
  );
  let recordingPath: string | undefined;
  let timelineLogPath: string | undefined;
  const timelineEntries: TimelineEntry[] = [];
  const startedAtIso = new Date().toISOString();

  try {
    await setVoiceMode(enableVoiceLoop);
    await enableOverlay();
    await sleep(350);

    await startRecording();
    await sleep(300);

    const scenarioState: ScenarioState = {};
    const cues = buildTimelineCues(scenarioState);
    await runTimeline(cues, timelineEntries);
    await sleep(1200);
  } catch (error) {
    console.error('[lucas_pr_takeover] scenario failed:', (error as Error)?.message || error);
    try {
      await speak(
        'I hit an issue while running the timeline script, but I logged where it failed so we can rerun quickly.',
        'Reporting timeline failure'
      );
    } catch {
      // Ignore narration errors during failure recovery.
    }
  } finally {
    recordingPath = await stopRecording();
    await setVoiceMode(false);
    await disableOverlay();

    const finishedAtIso = new Date().toISOString();
    timelineLogPath = writeTimelineLog(timelineEntries, startedAtIso, finishedAtIso, recordingPath);

    if (recordingPath) {
      console.log(
        `\nLucas PR takeover scenario complete. Recording: ${recordingPath}${timelineLogPath ? `\nTimeline log: ${timelineLogPath}` : ''}`
      );
    } else {
      console.log(
        `\nLucas PR takeover scenario complete. Recording path unavailable.${timelineLogPath ? `\nTimeline log: ${timelineLogPath}` : ''}`
      );
    }
  }
}

void main()
  .then(() => {
    setTimeout(() => process.exit(0), 50);
  })
  .catch(error => {
    console.error('[lucas_pr_takeover] fatal:', (error as Error)?.message || error);
    setTimeout(() => process.exit(1), 50);
  });
