/**
 * Manual chat-driven E2E:
 * Agent creates real screen-recorded clips, generates Lucas narration, and edits with custom_kdenlive.
 *
 * Run with:
 *   SERVER_PORT=49217 npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-kdenlive-marketing-chat.e2e.test.ts
 *
 * Notes:
 * - This is a manual E2E script (skipped under Jest).
 * - Requires a configured chat provider (default: codex, override with AGLIT_E2E_PROVIDER).
 * - Requires an interactive desktop session for p1_desktop recording.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TestHarness } from '@aglit-ai/testing';
import { ROOT_AGENT_EXAMPLE_PHRASES } from '../../../../../../../../default-workspace/src/agents/root-agent';

const harness = new TestHarness();

type SupportedProvider = 'gemini' | 'claude' | 'codex' | 'qwen';

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
};

type ResolvedAgent = {
  id: string;
  name: string;
  createdByTestHarness: boolean;
};

type StreamEvent = {
  type: string;
  data?: Record<string, unknown>;
  delta?: string;
  error?: string;
  reason?: string;
};

const TOOL_IDS = [
  'p1_chat',
  'p1_desktop',
  'p1_browser',
  'p1_system',
  'p1_avatar',
  'p1_custom',
  'p1_file',
] as const;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function resolveProviderFromEnv(): SupportedProvider {
  const raw = (process.env.AGLIT_E2E_PROVIDER || 'codex').trim().toLowerCase();
  if (raw === 'gemini' || raw === 'claude' || raw === 'codex' || raw === 'qwen') {
    return raw;
  }
  return 'codex';
}

function assertFileLooksLikeMp4(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing expected MP4 at ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error(`Invalid MP4 at ${filePath} (size=${stat.size})`);
  }
  const head = fs.readFileSync(filePath).subarray(0, 32).toString('ascii');
  if (!head.includes('ftyp')) {
    throw new Error(`MP4 header missing ftyp for ${filePath}`);
  }
}

function getMediaDurationSeconds(filePath: string): number {
  const stdout = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { encoding: 'utf8' }
  );
  const value = Number.parseFloat(stdout.trim());
  return Number.isFinite(value) ? value : 0;
}

function looksLikeSelfiePhrase(phrase: string): boolean {
  const p = phrase.toLowerCase();
  return (
    p.includes('headshot') ||
    p.includes('selfie') ||
    (p.includes('take a photo of me') && p.includes('professional'))
  );
}

function getHeroPhrasesExcludingSelfie(limit = 4): string[] {
  return ROOT_AGENT_EXAMPLE_PHRASES.filter(entry => entry.tags?.includes('hero'))
    .map(entry => entry.phrase.trim())
    .filter(Boolean)
    .filter(phrase => !looksLikeSelfiePhrase(phrase))
    .slice(0, limit);
}

function buildLucasNarrationScript(phrases: string[]): string {
  const highlights = phrases.slice(0, 3);
  const lines = [
    'Welcome to Aglit AI.',
    'I am Lucas, your AI operator across desktop, web, and mobile.',
    'In this text mode walkthrough, I will show practical prompts and autonomous execution.',
    ...highlights.map((phrase, index) => `Example ${index + 1}. ${phrase}`),
    'Aglit plans, executes, and verifies tasks with the right tools.',
    'Now watch this quick professional demo created end to end by an Aglit agent.',
  ];
  return lines.join(' ');
}

function writeMarketingSubtitleFile(subtitlePath: string, phrases: string[]): void {
  const baseLines = [
    'Aglit AI: one assistant across desktop, web, and mobile.',
    'Text mode prompt -> autonomous execution -> verified result.',
    'Professional demo rendered with custom_kdenlive.',
  ];
  const lines = [
    ...baseLines,
    ...phrases.slice(0, 3).map(phrase => `Example: ${phrase}`),
    'Lucas narration generated via p1_avatar.',
  ];

  const secondsPerLine = 3;
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const start = i * secondsPerLine;
    const end = start + secondsPerLine;
    const startStamp = `00:00:${String(start).padStart(2, '0')},000`;
    const endStamp = `00:00:${String(end).padStart(2, '0')},000`;
    blocks.push(String(i + 1), `${startStamp} --> ${endStamp}`, lines[i]!, '');
  }
  fs.writeFileSync(subtitlePath, blocks.join('\n'), 'utf8');
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toFileUri(filePath: string): string {
  const abs = path.resolve(filePath);
  const withForwardSlashes = abs.replace(/\\/g, '/');
  const prefixed = withForwardSlashes.startsWith('/')
    ? withForwardSlashes
    : `/${withForwardSlashes}`;
  return `file://${prefixed}`;
}

function writeSlideFile(params: {
  filePath: string;
  title: string;
  body: string;
  accent: string;
  logoUri?: string;
}): void {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(params.title)}</title>
  <style>
    :root {
      --bg: #0b1220;
      --panel: rgba(11, 18, 32, 0.82);
      --text: #f3f4f6;
      --muted: #9ca3af;
      --accent: ${params.accent};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 10% 20%, rgba(255,255,255,0.10), transparent 45%),
        radial-gradient(circle at 80% 10%, rgba(99,102,241,0.20), transparent 30%),
        linear-gradient(130deg, #0b1220, #111827 55%, #1f2937);
      display: grid;
      place-items: center;
      overflow: hidden;
    }
    .card {
      width: min(88vw, 1120px);
      padding: 42px 46px;
      border-radius: 24px;
      background: var(--panel);
      border: 1px solid rgba(255,255,255,0.20);
      box-shadow: 0 30px 80px rgba(0,0,0,0.45);
      backdrop-filter: blur(6px);
      transform: translateY(24px) scale(0.98);
      opacity: 0;
      animation: cardIn 950ms cubic-bezier(.2,.8,.2,1) forwards;
    }
    .eyebrow {
      color: var(--muted);
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.16em;
      margin-bottom: 16px;
    }
    h1 {
      margin: 0 0 16px 0;
      line-height: 1.1;
      font-size: clamp(34px, 4vw, 56px);
      max-width: 18ch;
    }
    p {
      margin: 0;
      color: #d1d5db;
      font-size: clamp(19px, 2.2vw, 30px);
      line-height: 1.35;
      max-width: 44ch;
    }
    .chip {
      margin-top: 26px;
      display: inline-block;
      font-size: 14px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      border: 1px solid color-mix(in srgb, var(--accent) 65%, white);
      color: color-mix(in srgb, var(--accent) 55%, white);
      padding: 9px 14px;
      border-radius: 999px;
      animation: pulse 1.8s ease-in-out infinite;
    }
    .logo {
      position: absolute;
      top: 22px;
      right: 24px;
      width: 64px;
      height: 64px;
      border-radius: 14px;
      object-fit: cover;
      box-shadow: 0 12px 32px rgba(0,0,0,0.40);
      border: 1px solid rgba(255,255,255,0.28);
      opacity: 0;
      animation: fadeIn 700ms ease 350ms forwards;
    }
    .bar {
      position: fixed;
      bottom: 0;
      left: 0;
      width: 0%;
      height: 6px;
      background: linear-gradient(90deg, var(--accent), #22d3ee);
      animation: grow 3.2s linear forwards;
    }
    @keyframes cardIn { to { opacity: 1; transform: translateY(0) scale(1); } }
    @keyframes fadeIn { to { opacity: 1; } }
    @keyframes grow { to { width: 100%; } }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 32%, transparent); }
      50% { box-shadow: 0 0 0 11px color-mix(in srgb, var(--accent) 2%, transparent); }
    }
  </style>
</head>
<body>
  ${params.logoUri ? `<img class="logo" src="${params.logoUri}" alt="Aglit logo" />` : ''}
  <main class="card">
    <div class="eyebrow">Aglit AI Product Demo</div>
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.body)}</p>
    <div class="chip">Text mode workflow</div>
  </main>
  <div class="bar"></div>
</body>
</html>`;
  fs.writeFileSync(params.filePath, html, 'utf8');
}

function createSlideDeck(
  workDir: string,
  phrases: string[]
): { htmlPaths: string[]; slideUrls: string[] } {
  const logoPath = path.resolve('packages/types/assets/branding/icon-source.png');
  const logoUri = fs.existsSync(logoPath) ? toFileUri(logoPath) : undefined;

  const slides = [
    {
      title: 'One assistant for your entire stack',
      body: phrases[0] || 'Plan and execute across desktop, web, and mobile.',
      accent: '#22d3ee',
    },
    {
      title: 'From prompt to verified result',
      body: phrases[1] || 'Aglit uses tools end to end and validates outcomes.',
      accent: '#34d399',
    },
    {
      title: 'Production-ready automation',
      body: phrases[2] || 'Use professional workflows with reusable agent behavior.',
      accent: '#f59e0b',
    },
  ];

  const htmlPaths: string[] = [];
  const slideUrls: string[] = [];
  slides.forEach((slide, index) => {
    const filePath = path.join(workDir, `slide-${index + 1}.html`);
    writeSlideFile({
      filePath,
      title: slide.title,
      body: slide.body,
      accent: slide.accent,
      logoUri,
    });
    htmlPaths.push(filePath);
    slideUrls.push(toFileUri(filePath));
  });
  return { htmlPaths, slideUrls };
}

function parsePotentialJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

function collectStringValuesByKey(node: unknown, keys: Set<string>, out: string[]): void {
  const visited = new Set<unknown>();

  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return;
    const parsed = parsePotentialJson(value);

    if (typeof parsed === 'string') {
      return;
    }
    if (typeof parsed !== 'object') {
      return;
    }
    if (visited.has(parsed)) {
      return;
    }
    visited.add(parsed);

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        walk(item);
      }
      return;
    }

    const obj = parsed as Record<string, unknown>;
    for (const [key, child] of Object.entries(obj)) {
      if (keys.has(key) && typeof child === 'string') {
        out.push(child.trim());
      }
      walk(child);
    }
  };

  walk(node);
}

function maybeToLocalPath(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/session-assets/')) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return null;

  if (trimmed.startsWith('file://')) {
    try {
      const url = new URL(trimmed);
      const fsPath =
        process.platform === 'win32'
          ? decodeURIComponent(url.pathname).replace(/^\//, '')
          : decodeURIComponent(url.pathname);
      return fs.existsSync(fsPath) ? path.resolve(fsPath) : null;
    } catch {
      return null;
    }
  }

  const normalized = path.resolve(trimmed);
  return fs.existsSync(normalized) ? normalized : null;
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

function extractPathsFromExecutionResult(result: unknown, keys: string[]): string[] {
  const collected: string[] = [];
  collectStringValuesByKey(result, new Set(keys), collected);
  return unique(
    collected
      .map(maybeToLocalPath)
      .filter((candidate): candidate is string => typeof candidate === 'string')
  );
}

function extractStringValuesByKey(result: unknown, keys: string[]): string[] {
  const collected: string[] = [];
  collectStringValuesByKey(result, new Set(keys), collected);
  return unique(collected.map(value => value.trim()).filter(Boolean));
}

function extractSessionIdFromSendResult(rawResult: unknown): string | null {
  const candidates = extractStringValuesByKey(rawResult, ['sessionId']);
  const ids = [
    ...(Array.isArray(candidates) ? candidates : []),
    String((rawResult as any)?._meta?.sessionId || ''),
    String((rawResult as any)?._meta?.result?.sessionId || ''),
  ]
    .map(value => value.trim())
    .filter(Boolean);

  const direct = ids.find(value => value.startsWith('chat-'));
  return direct || null;
}

function getUserDataPath(): string {
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  return path.join(os.homedir(), '.config', 'Aglit AI (Dev)');
}

function findSessionRecordedClips(agentId: string, sessionId: string): string[] {
  const desktopDir = path.join(
    getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    'desktop'
  );
  if (!fs.existsSync(desktopDir)) return [];

  const files = fs
    .readdirSync(desktopDir, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(desktopDir, entry.name))
    .filter(filePath => filePath.toLowerCase().endsWith('.mp4'))
    .filter(filePath => {
      const name = path.basename(filePath).toLowerCase();
      return !name.includes('thumbnail');
    })
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);

  return unique(files.map(filePath => path.resolve(filePath)));
}

function findSessionIdByPromptHints(agentId: string, hints: string[]): string | null {
  const sessionsRoot = path.join(getUserDataPath(), 'agents', agentId, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;

  const recent = fs
    .readdirSync(sessionsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => name !== 'hidden')
    .sort((a, b) => {
      const aTime = fs.statSync(path.join(sessionsRoot, a)).mtimeMs;
      const bTime = fs.statSync(path.join(sessionsRoot, b)).mtimeMs;
      return bTime - aTime;
    })
    .slice(0, 40);

  for (const sessionId of recent) {
    const sessionDir = path.join(sessionsRoot, sessionId);
    const candidates = [
      path.join(sessionDir, 'session-config.json'),
      path.join(sessionDir, 'conversation.jsonl'),
    ];
    for (const filePath of candidates) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const text = fs.readFileSync(filePath, 'utf8');
        if (hints.some(hint => hint && text.includes(hint))) {
          return sessionId;
        }
      } catch {
        // Keep scanning.
      }
    }
  }
  return null;
}

function wasCustomKdenliveInvocation(execution: ToolExecution): boolean {
  if (execution.toolName === 'custom_kdenlive') return true;
  if (execution.toolName !== 'p1_custom') return false;
  const args = execution.arguments || {};
  if (args.action !== 'invoke') return false;
  const target = String(args.x_aglit_tool_name || '');
  return target === 'custom_kdenlive' || target.startsWith('custom_kdenlive:');
}

function wasP1VideoInvocation(execution: ToolExecution): boolean {
  if (execution.toolName === 'p1_video') return true;
  if (execution.toolName !== 'p1_custom') return false;
  return (
    execution.arguments?.action === 'invoke' &&
    String(execution.arguments?.x_aglit_tool_name || '') === 'p1_video'
  );
}

function wasLucasSpeakInvocation(execution: ToolExecution): boolean {
  return (
    execution.toolName === 'p1_avatar' &&
    execution.arguments?.action === 'speak' &&
    String(execution.arguments?.avatarId || '') === 'aglit'
  );
}

function wasDesktopStopRecordingInvocation(execution: ToolExecution): boolean {
  return execution.toolName === 'p1_desktop' && execution.arguments?.action === 'stop_recording';
}

async function waitForConversation(params: {
  agentId: string;
  sessionId: string;
  timeoutMs: number;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText: string }> {
  const start = Date.now();
  let lastExecutions: ToolExecution[] = [];
  let lastAssistantText = '';

  while (Date.now() - start < params.timeoutMs) {
    try {
      const chat = await harness.getChat(params.sessionId, { agentId: params.agentId });
      const conversation: any = chat.conversation || {};
      const executions = Array.isArray(conversation.toolExecutions)
        ? (conversation.toolExecutions as ToolExecution[])
        : [];
      const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
      const assistantText =
        messages
          .filter(
            (message: any) => message?.role === 'assistant' && typeof message?.content === 'string'
          )
          .map((message: any) => String(message.content))
          .at(-1) || '';

      lastExecutions = executions;
      if (assistantText) {
        lastAssistantText = assistantText;
      }

      if (executions.length > 0) {
        return { toolExecutions: executions, assistantText: lastAssistantText };
      }
    } catch {
      // Session may not be immediately readable; keep polling briefly.
    }

    await sleep(1500);
  }

  return { toolExecutions: lastExecutions, assistantText: lastAssistantText };
}

async function waitForMarketingCompletion(params: {
  agentId: string;
  sessionId: string;
  timeoutMs: number;
  expectedOutputPath: string;
  expectedNarrationPath: string;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText: string }> {
  const start = Date.now();
  let latestExecutions: ToolExecution[] = [];
  let latestAssistantText = '';

  while (Date.now() - start < params.timeoutMs) {
    const { toolExecutions, assistantText } = await waitForConversation({
      agentId: params.agentId,
      sessionId: params.sessionId,
      timeoutMs: 12_000,
    });
    latestExecutions = toolExecutions;
    if (assistantText) {
      latestAssistantText = assistantText;
    }

    const usedP1Video = toolExecutions.some(wasP1VideoInvocation);
    if (usedP1Video) {
      throw new Error('Detected p1_video usage; this scenario requires custom_kdenlive only.');
    }

    const usedKdenlive = toolExecutions.some(wasCustomKdenliveInvocation);
    const usedLucasSpeak = toolExecutions.some(wasLucasSpeakInvocation);
    const stopRecordingCount = toolExecutions.filter(wasDesktopStopRecordingInvocation).length;
    const hasOutput = fs.existsSync(params.expectedOutputPath);
    const hasNarration = fs.existsSync(params.expectedNarrationPath);

    if (usedKdenlive && usedLucasSpeak && stopRecordingCount >= 3 && hasOutput && hasNarration) {
      return { toolExecutions, assistantText: latestAssistantText };
    }

    await sleep(2000);
  }

  return { toolExecutions: latestExecutions, assistantText: latestAssistantText };
}

async function runChatStream(params: {
  baseUrl: string;
  agentId: string;
  sessionId: string;
  query: string;
  timeoutMs: number;
}): Promise<{
  toolExecutions: ToolExecution[];
  assistantText: string;
  events: StreamEvent[];
  eventTypeCounts: Record<string, number>;
  unauthorizedErrors: string[];
}> {
  const url = `${params.baseUrl}/chats/${encodeURIComponent(params.agentId)}/stream`;
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), params.timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        query: params.query,
        sessionId: params.sessionId,
        autoApproveTools: true,
      }),
      signal: abortController.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`HTTP ${response.status}: ${text}`);
    }

    const text = await response.text();
    const events: StreamEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        events.push(JSON.parse(payload) as StreamEvent);
      } catch {
        // Ignore malformed event lines.
      }
    }

    const toolExecutions: ToolExecution[] = [];
    const toolStartsById = new Map<string, StreamEvent>();
    const toolStartsByInvocationId = new Map<
      string,
      { toolName: string; arguments: Record<string, unknown> }
    >();
    let assistantText = '';
    const eventTypeCounts: Record<string, number> = {};
    const unauthorizedErrors: string[] = [];

    for (const event of events) {
      eventTypeCounts[event.type] = (eventTypeCounts[event.type] || 0) + 1;

      if (event.type === 'error' && event.error) {
        throw new Error(event.error);
      }

      if (event.type === 'tool_start' && event.data) {
        const toolName = String(event.data.toolName || '');
        const toolId = String(event.data.id || toolName);
        toolStartsById.set(toolId, event);
      }

      if (event.type === 'tool_complete' && event.data) {
        const toolName = String(event.data.toolName || '');
        const toolId = String(event.data.id || toolName);
        const start = toolStartsById.get(toolId);
        const args =
          (start?.data?.arguments as Record<string, unknown> | undefined) ||
          (event.data.arguments as Record<string, unknown> | undefined) ||
          {};
        toolExecutions.push({
          toolName,
          arguments: args,
          result: event.data.result,
          isError: false,
        });
      }

      if (event.type === 'output' && typeof event.data === 'string') {
        const trimmed = event.data.trim();
        if (!trimmed) continue;
        try {
          const payload = JSON.parse(trimmed) as Record<string, unknown>;
          const payloadType = String(payload.type || '');

          if (payloadType === 'tool_use') {
            const toolId = String(payload.tool_id || '');
            const toolName = String(payload.tool_name || '');
            const parameters = (payload.parameters as Record<string, unknown> | undefined) || {};
            if (toolId && toolName) {
              toolStartsByInvocationId.set(toolId, { toolName, arguments: parameters });
            }
          }

          if (payloadType === 'tool_result') {
            const toolId = String(payload.tool_id || '');
            const start = toolStartsByInvocationId.get(toolId);
            const toolName = start?.toolName || String(payload.tool_name || '');
            const output = payload.output;
            const status = String(payload.status || '');
            if (status.toLowerCase() === 'error' && typeof output === 'string') {
              if (output.toLowerCase().includes('unauthorized')) {
                unauthorizedErrors.push(output);
              }
            }
            if (toolName) {
              toolExecutions.push({
                toolName,
                arguments: start?.arguments || {},
                result: output,
                isError: status.toLowerCase() === 'error',
              });
            }
          }

          if (
            payloadType === 'message' &&
            String(payload.role || '').toLowerCase() === 'assistant' &&
            typeof payload.content === 'string'
          ) {
            assistantText += String(payload.content);
          }
        } catch {
          // Ignore non-JSON payload lines in output events.
        }
      }

      if (event.type === 'text_delta' && typeof event.delta === 'string') {
        assistantText += event.delta;
      }
    }

    return { toolExecutions, assistantText, events, eventTypeCounts, unauthorizedErrors };
  } finally {
    clearTimeout(timeoutId);
  }
}

function openFileBestEffort(filePath: string): void {
  try {
    if (process.platform === 'win32') {
      const ps = spawn(
        'powershell.exe',
        ['-NoProfile', '-Command', `Start-Process -FilePath ${JSON.stringify(filePath)}`],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      ps.unref();
      return;
    }
    if (process.platform === 'darwin') {
      const proc = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
      proc.unref();
      return;
    }
    const proc = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' });
    proc.unref();
  } catch {
    // Best-effort only.
  }
}

async function main(): Promise<void> {
  console.log('custom_kdenlive marketing chat E2E (agent-recorded clips)');
  console.log('='.repeat(72));

  const available = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
  if (!available) {
    throw new Error('Server not available. Start with "pnpm run dev".');
  }

  const phrases = getHeroPhrasesExcludingSelfie(4);
  if (phrases.length < 3) {
    throw new Error('Not enough non-selfie hero phrases to build the demo.');
  }

  const provider = resolveProviderFromEnv();
  let testAgent: ResolvedAgent;
  try {
    const created = await harness.createTestAgent({
      name: `marketing-kdenlive-e2e-${Date.now().toString(36)}`,
      provider,
      hidden: true,
      toolIds: [...TOOL_IDS],
      systemPrompt:
        'You are a precise production-demo operator. Execute required tools exactly, avoid substitutes, and return concise verification.',
    });
    testAgent = { ...created, createdByTestHarness: true };
  } catch (error: any) {
    const message = String(error?.message || error);
    if (!message.toLowerCase().includes('unauthorized')) {
      throw error;
    }
    console.log('Agent creation unauthorized; falling back to root-agent.');
    testAgent = { id: 'root-agent', name: 'root-agent', createdByTestHarness: false };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kdenlive-marketing-e2e-'));
  const { slideUrls } = createSlideDeck(workDir, phrases);
  const subtitlePath = path.join(workDir, 'marketing.srt');
  const narrationPath = path.join(workDir, 'lucas-narration.wav');
  const outputPath = path.join(workDir, 'aglit-marketing-demo.mp4');

  writeMarketingSubtitleFile(subtitlePath, phrases);
  const narrationScript = buildLucasNarrationScript(phrases);

  const prompt = [
    'Create a professional text-mode Aglit AI marketing video.',
    'You must create real screen-recorded clips first, then edit with custom_kdenlive.',
    '',
    'Hard requirements:',
    '- Do not use p1_video.',
    '- Use p1_desktop start_recording and stop_recording to create at least 3 clips.',
    '- For each clip: navigate to one slide URL, wait about 3 seconds, then stop recording.',
    '- Use p1_system action="wait" for timed waits.',
    '- Use p1_avatar action="speak" with avatarId="aglit" for narration.',
    '- Use custom_kdenlive action="simple_edit" to combine clips + narration + subtitles.',
    '',
    'Inputs:',
    `- slide 1 url: ${slideUrls[0]}`,
    `- slide 2 url: ${slideUrls[1]}`,
    `- slide 3 url: ${slideUrls[2]}`,
    `- subtitlePath: ${subtitlePath}`,
    `- narration output path: ${narrationPath}`,
    `- final outputPath: ${outputPath}`,
    '',
    'Narration text for Lucas (use exactly this content):',
    narrationScript,
    '',
    'Hero examples to mention (selfie phrase excluded):',
    ...phrases.map((phrase, index) => `${index + 1}. ${phrase}`),
    '',
    'Required sequence:',
    '1) Create clip-1, clip-2, clip-3 via p1_desktop recording while showing each slide URL.',
    '2) Generate narration to the exact narration output path.',
    '3) Run custom_kdenlive simple_edit with clips + audioPath + subtitlePath + subtitleMode="burn" + overwrite=true + provided outputPath.',
    '4) Verify output exists and return absolute paths for clip files, narration file, and final video.',
  ].join('\n');

  let toolExecutions: ToolExecution[] = [];
  let assistantText = '';
  let resolvedSessionId: string | null = null;

  const sendResult = await harness.executeTool(
    'p1_chat',
    {
      action: 'send_message',
      agent_id: testAgent.id,
      message: prompt,
      enable_agent_mode: true,
      await_response: false,
      provider,
    },
    testAgent.id,
    {
      sessionId: null,
      timeout: 2 * 60 * 1000,
      reason: 'E2E: agent-driven marketing video creation',
    }
  );

  if (sendResult.success) {
    resolvedSessionId =
      extractSessionIdFromSendResult(sendResult.rawResult) ||
      findSessionIdByPromptHints(testAgent.id, [outputPath, narrationPath, subtitlePath]) ||
      null;
    if (!resolvedSessionId) {
      throw new Error('p1_chat send_message succeeded but sessionId could not be resolved.');
    }

    console.log(`sessionId (p1_chat): ${resolvedSessionId}`);
    const completed = await waitForMarketingCompletion({
      agentId: testAgent.id,
      sessionId: resolvedSessionId,
      timeoutMs: 12 * 60 * 1000,
      expectedOutputPath: outputPath,
      expectedNarrationPath: narrationPath,
    });
    toolExecutions = completed.toolExecutions;
    assistantText = completed.assistantText;
  } else {
    const sendError = sendResult.error || sendResult.response || 'unknown send_message failure';
    if (harness.looksLikeProviderMisconfiguration(sendResult)) {
      throw new Error(`Provider unavailable/misconfigured for ${provider}: ${sendError}`);
    }

    const fallbackSessionId = `e2e-marketing-kdenlive-${Date.now().toString(36)}`;
    resolvedSessionId = fallbackSessionId;
    console.log(`p1_chat send_message failed (${sendError}). Falling back to stream mode...`);
    console.log(`sessionId (stream fallback): ${fallbackSessionId}`);

    const streamResult = await runChatStream({
      baseUrl: harness.baseUrl,
      agentId: testAgent.id,
      sessionId: fallbackSessionId,
      query: prompt,
      timeoutMs: 12 * 60 * 1000,
    });
    toolExecutions = streamResult.toolExecutions;
    assistantText = streamResult.assistantText;

    if (!toolExecutions.length) {
      const eventSummary = Object.entries(streamResult.eventTypeCounts)
        .map(([eventType, count]) => `${eventType}=${count}`)
        .join(', ');
      const unauthorizedSample = streamResult.unauthorizedErrors[0];
      throw new Error(
        [
          'No tool executions were recorded in stream fallback mode.',
          `Event types: ${eventSummary || 'none'}.`,
          unauthorizedSample ? `Unauthorized sample: ${unauthorizedSample}` : '',
        ]
          .filter(Boolean)
          .join(' ')
      );
    }
  }

  if (!toolExecutions.length) {
    throw new Error('No tool executions were recorded in the chat conversation.');
  }

  const usedKdenlive = toolExecutions.some(wasCustomKdenliveInvocation);
  const usedP1Video = toolExecutions.some(wasP1VideoInvocation);
  const usedLucasSpeak = toolExecutions.some(wasLucasSpeakInvocation);
  const stopRecordingExecutions = toolExecutions.filter(wasDesktopStopRecordingInvocation);

  if (!usedKdenlive) {
    throw new Error('Expected custom_kdenlive usage but no invocation was found.');
  }
  if (usedP1Video) {
    throw new Error('Detected p1_video usage; this scenario requires custom_kdenlive only.');
  }
  if (!usedLucasSpeak) {
    throw new Error('Expected Lucas narration via p1_avatar speak avatarId=aglit.');
  }

  let clipCandidates = unique(
    stopRecordingExecutions.flatMap(execution =>
      extractPathsFromExecutionResult(execution.result, ['outputPath', 'recordingPath', 'filePath'])
    )
  ).filter(
    candidate =>
      candidate.toLowerCase().endsWith('.mp4') || candidate.toLowerCase().endsWith('.mov')
  );

  if (clipCandidates.length < 3 && resolvedSessionId) {
    clipCandidates = unique([
      ...clipCandidates,
      ...findSessionRecordedClips(testAgent.id, resolvedSessionId),
    ]);
  }

  if (clipCandidates.length < 3) {
    throw new Error(
      `Expected at least 3 recorded clips, found ${clipCandidates.length}. Found: ${clipCandidates.join(', ')}`
    );
  }

  const expectedKdenliveOutputInArgs = toolExecutions
    .filter(wasCustomKdenliveInvocation)
    .some(execution => {
      const payload = execution.arguments?.payload as Record<string, unknown> | undefined;
      return payload?.outputPath === outputPath || execution.arguments?.outputPath === outputPath;
    });
  if (!expectedKdenliveOutputInArgs) {
    throw new Error(
      'custom_kdenlive was invoked, but not with the expected outputPath for this run.'
    );
  }

  if (!fs.existsSync(narrationPath)) {
    throw new Error(`Lucas narration file not found. Expected at: ${narrationPath}`);
  }
  if (!fs.existsSync(outputPath)) {
    throw new Error(`Final rendered video not found at: ${outputPath}`);
  }

  assertFileLooksLikeMp4(outputPath);

  const clipDurations = clipCandidates.map(filePath => ({
    filePath,
    durationSec: getMediaDurationSeconds(filePath),
  }));
  const finalDurationSec = getMediaDurationSeconds(outputPath);

  console.log('\nResult summary');
  console.log('-'.repeat(72));
  console.log(`Provider: ${provider}`);
  console.log(
    `Agent: ${testAgent.id}${testAgent.createdByTestHarness ? ' (test agent)' : ' (fallback)'}`
  );
  console.log(`Output video: ${outputPath}`);
  console.log(`Lucas narration: ${narrationPath}`);
  console.log(`Recorded clips: ${clipCandidates.length}`);
  clipDurations.forEach((clip, index) => {
    console.log(`  clip ${index + 1}: ${clip.filePath} (${clip.durationSec.toFixed(2)}s)`);
  });
  console.log(`Final duration: ${finalDurationSec.toFixed(2)}s`);
  console.log(`Tool count: ${toolExecutions.length}`);
  console.log(`custom_kdenlive used: ${usedKdenlive}`);
  console.log(`p1_video used: ${usedP1Video}`);
  console.log(`Lucas speak used: ${usedLucasSpeak}`);
  console.log(`Assistant summary (first 350 chars): ${(assistantText || '').slice(0, 350)}`);

  if (process.env.AGLIT_E2E_OPEN_OUTPUT !== '0') {
    openFileBestEffort(outputPath);
    console.log('\nOpened output video in default player (best effort).');
  }

  console.log(
    '\nPASS: agent captured real clips and rendered marketing video via custom_kdenlive.'
  );
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;
if (IS_JEST) {
  describe('custom_kdenlive marketing chat E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main()
    .catch(error => {
      console.error('Fatal error:', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      try {
        await harness.cleanup();
      } catch {
        // Ignore cleanup failures on manual scripts.
      }
    });
}
