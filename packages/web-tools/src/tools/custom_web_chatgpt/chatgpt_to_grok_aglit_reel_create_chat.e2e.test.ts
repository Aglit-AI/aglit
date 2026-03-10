/**
 * Create-chat E2E: produce a real Aglit AI Reel via chat delegation.
 *
 * Flow:
 * 1) p1_chat send_message to a temporary producer agent
 * 2) Agent runs custom_web_chatgpt (generate/edit keyframe) + custom_web_grok (video imagine)
 * 3) Script polls chat/session artifacts for downloaded MP4
 * 4) Optional ffmpeg vertical polish pass + objective quality gate
 *
 * Run:
 *   npx tsx packages/web-tools/src/tools/custom_web_chatgpt/chatgpt_to_grok_aglit_reel_create_chat.e2e.test.ts
 *
 * Env overrides (no global defaults are changed):
 *   AGLIT_TEST_BASE_URL=http://localhost:49217
 *   SERVER_PORT=49217
 *   REEL_PROVIDER=codex
 *   REEL_AGENT_ID=<existingAgentId>            # optional; skip temp agent creation
 *   REEL_SESSION_ID=reel-create-chat-<id>      # optional
 *   REEL_RUN_TIMEOUT_MS=1800000
 *   REEL_POLL_MS=4000
 *   REEL_TARGET_QUALITY_SCORE=8
 *   REEL_MAX_DURATION_S=12
 *   REEL_MIN_VIDEO_BYTES=700000
 *   REEL_FRAME_SAMPLE_COUNT=5
 *   REEL_MIN_UNIQUE_FRAMES=3
 *   REEL_MIN_SCENE_CHANGES=1
 *   REEL_OPEN_RESULT=1
 *   REEL_OPEN_CHAT_SESSION=1
 *   REEL_KEEP_AGENT=1
 *   REEL_PROMPT="..."
 */

import { TestHarness } from '@aglit-ai/testing';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

type AnyRecord = Record<string, unknown>;

type ToolExecution = {
  toolName?: string;
  arguments?: AnyRecord;
  result?: unknown;
  status?: string;
  isError?: boolean;
};

type ChatProvider = 'claude' | 'codex' | 'gemini' | 'qwen';

type VideoProbe = {
  width: number;
  height: number;
  durationSec: number;
  bitRate: number;
  fileBytes: number;
};

type FrameSample = {
  filePath: string;
  timeSec: number;
  sha256: string;
};

type FrameDiagnostics = {
  sampleFrames: FrameSample[];
  uniqueFrameHashes: number;
  sceneChanges: number;
  minUniqueFrameHashes: number;
  minSceneChanges: number;
  meetsMinimum: boolean;
};

const harness = new TestHarness();

const REEL_PROVIDER = normalizeProvider(process.env.REEL_PROVIDER);
const REEL_AGENT_ID = process.env.REEL_AGENT_ID?.trim() || null;
const REEL_SESSION_ID =
  process.env.REEL_SESSION_ID?.trim() || `reel-create-chat-${Date.now().toString(36)}`;
const USE_EXISTING_SESSION = process.env.REEL_USE_EXISTING_SESSION === '1';
const REEL_PROMPT = process.env.REEL_PROMPT?.trim() || buildDefaultPrompt();

const RUN_TIMEOUT_MS = readNumberEnv('REEL_RUN_TIMEOUT_MS', 20 * 60_000);
const POLL_MS = readNumberEnv('REEL_POLL_MS', 4_000);
const TARGET_QUALITY = readNumberEnv('REEL_TARGET_QUALITY_SCORE', 8);
const MAX_DURATION_S = readNumberEnv('REEL_MAX_DURATION_S', 12);
const MIN_VIDEO_BYTES = readNumberEnv('REEL_MIN_VIDEO_BYTES', 700_000);
const FRAME_SAMPLE_COUNT = Math.max(3, Math.floor(readNumberEnv('REEL_FRAME_SAMPLE_COUNT', 5)));
const MIN_UNIQUE_FRAMES = Math.max(2, Math.floor(readNumberEnv('REEL_MIN_UNIQUE_FRAMES', 3)));
const MIN_SCENE_CHANGES = Math.max(1, Math.floor(readNumberEnv('REEL_MIN_SCENE_CHANGES', 1)));
const OUTPUT_ROOT =
  process.env.REEL_OUTPUT_ROOT?.trim() || path.join(process.cwd(), '.tmp', 'reel-output');
const FRAME_OUTPUT_DIR = process.env.REEL_FRAME_DIR?.trim() || path.join(OUTPUT_ROOT, 'frames');
const SKIP_POLISH = process.env.REEL_SKIP_POLISH === '1';
const OPEN_RESULT = process.env.REEL_OPEN_RESULT !== '0';
const OPEN_CHAT_SESSION = process.env.REEL_OPEN_CHAT_SESSION !== '0';
const KEEP_AGENT = process.env.REEL_KEEP_AGENT === '1';

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeProvider(rawProvider: string | undefined): ChatProvider {
  const normalized = (rawProvider || 'codex').trim().toLowerCase();
  if (
    normalized === 'claude' ||
    normalized === 'codex' ||
    normalized === 'gemini' ||
    normalized === 'qwen'
  ) {
    return normalized;
  }
  return 'codex';
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isUsableDownloadStreamId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^\d+$/.test(trimmed)) return false;
  if (/^(window|display):\d+(?::|$)/i.test(trimmed)) return false;
  if (trimmed.startsWith('desktop:')) return false;
  if (!/^download-/i.test(trimmed)) return false;

  const normalized = trimmed.toLowerCase();
  const blocked = new Set([
    'download-stream',
    'download-url',
    'download-file',
    'download-stream-id',
    'download-id',
  ]);
  if (blocked.has(normalized)) return false;
  if (
    normalized.includes('validation') ||
    normalized.includes('guard') ||
    normalized.includes('retry') ||
    normalized.includes('lookup') ||
    normalized.includes('handoff')
  ) {
    return false;
  }

  // Real browser stream IDs include a randomized suffix (for example: download-foo_mp4-8h7y9f).
  return /^download-[a-z0-9._]+-[a-z0-9]{6,}$/i.test(trimmed);
}

function normalizeCandidatePath(candidate: string): string {
  const cleaned = candidate
    .trim()
    .replace(/^[`"'(]+/, '')
    .replace(/[)`"',.;:]+$/, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('~/')) {
    return path.join(os.homedir(), cleaned.slice(2));
  }
  return cleaned;
}

function extractVideoPathCandidatesFromString(value: string): string[] {
  const matches = new Set<string>();
  const trimmed = value.trim();
  if (trimmed) {
    matches.add(trimmed);
  }

  const patterns = [
    /(?:[A-Za-z]:\\|\/)[^"'`\n\r]+?\.(?:mp4|mov|webm)(?:\?[^\s"'`<>]+)?/gi,
    /Location:\s*((?:[A-Za-z]:\\|\/)[^"'`\n\r]+?\.(?:mp4|mov|webm))/gi,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(value)) !== null) {
      if (match[1]) {
        matches.add(match[1]);
      } else if (match[0]) {
        matches.add(match[0]);
      }
    }
  }

  return Array.from(matches)
    .map(item => normalizeCandidatePath(item.split('?')[0] || item))
    .filter(item => /\.(mp4|mov|webm)$/i.test(item));
}

function collectVideoPathCandidates(value: unknown, sink: Set<string>): void {
  if (typeof value === 'string') {
    for (const candidate of extractVideoPathCandidatesFromString(value)) {
      sink.add(candidate);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectVideoPathCandidates(item, sink);
    }
    return;
  }

  if (value && typeof value === 'object') {
    for (const nested of Object.values(value as AnyRecord)) {
      collectVideoPathCandidates(nested, sink);
    }
  }
}

function resolveExistingVideoPath(candidates: Iterable<string>): string | null {
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    if (!fs.existsSync(candidate)) continue;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size >= MIN_VIDEO_BYTES) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function collectDownloadStreamIds(value: unknown, sink: Set<string>): void {
  if (typeof value === 'string') {
    const streamMentions = value.match(/Stream ID:\s*([A-Za-z0-9._:-]+)/gi) || [];
    for (const mention of streamMentions) {
      const parsed = mention.match(/Stream ID:\s*([A-Za-z0-9._:-]+)/i);
      const candidate = parsed?.[1]?.trim();
      if (candidate && isUsableDownloadStreamId(candidate)) {
        sink.add(candidate);
      }
    }
    const directTokens = value.match(/\bdownload-[A-Za-z0-9._:-]+\b/g) || [];
    for (const token of directTokens) {
      const candidate = token.trim();
      if (isUsableDownloadStreamId(candidate)) {
        sink.add(candidate);
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectDownloadStreamIds(item, sink);
    }
    return;
  }

  if (value && typeof value === 'object') {
    const obj = value as AnyRecord;
    const directKeys = ['downloadStreamId', 'download_stream_id', 'streamId', 'stream_id'];
    for (const key of directKeys) {
      const candidate = obj[key];
      if (isUsableDownloadStreamId(candidate)) {
        sink.add(candidate.trim());
      }
    }
    for (const nested of Object.values(obj)) {
      collectDownloadStreamIds(nested, sink);
    }
  }
}

function bestEffortOpen(filePath: string): void {
  if (!OPEN_RESULT) return;
  try {
    execFileSync('open', [filePath], { stdio: 'ignore' });
  } catch {
    // no-op
  }
}

function resolveBinaryFromPath(bin: string): string | null {
  const lookupCommand = process.platform === 'win32' ? 'where' : 'which';
  const probe = spawnSync(lookupCommand, [bin], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const first = (probe.stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  if (!first) return null;
  return fs.existsSync(first) ? first : null;
}

function resolveBinary(bin: 'ffmpeg' | 'ffprobe'): string | null {
  const envVar = bin === 'ffmpeg' ? 'AGLIT_FFMPEG_PATH' : 'AGLIT_FFPROBE_PATH';
  const envPath = process.env[envVar]?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const onPath = resolveBinaryFromPath(bin);
  if (onPath) return onPath;

  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(`/opt/homebrew/bin/${bin}`, `/usr/local/bin/${bin}`);
  } else if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || '';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || '';
    const chocolateyInstall = process.env.ChocolateyInstall || '';
    const userProfile = process.env.USERPROFILE || '';
    candidates.push(
      path.join(programFiles, 'ffmpeg', 'bin', `${bin}.exe`),
      path.join(programFilesX86, 'ffmpeg', 'bin', `${bin}.exe`),
      path.join(chocolateyInstall, 'bin', `${bin}.exe`),
      path.join(userProfile, 'scoop', 'shims', `${bin}.exe`)
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }

  return null;
}

function assertBinaryAvailable(bin: 'ffmpeg' | 'ffprobe'): string {
  const resolved = resolveBinary(bin);
  if (resolved) return resolved;

  const envVar = bin === 'ffmpeg' ? 'AGLIT_FFMPEG_PATH' : 'AGLIT_FFPROBE_PATH';
  const installHint =
    process.platform === 'win32'
      ? 'Install via `winget install Gyan.FFmpeg` or `choco install ffmpeg`.'
      : 'Install via `brew install ffmpeg`.';

  const guidance = [
    `Required binary not found: ${bin}.`,
    `Set ${envVar} to the full binary path, or install FFmpeg so ${bin} is on PATH.`,
    installHint,
  ].join(' ');

  throw new Error(guidance);
}

function assertBinaryRunnable(binPath: string): void {
  try {
    execFileSync(binPath, ['-version'], { stdio: 'ignore' });
  } catch {
    const installHint =
      process.platform === 'win32'
        ? 'Install/reinstall via `winget install Gyan.FFmpeg` or `choco install ffmpeg`.'
        : 'Install/reinstall via `brew install ffmpeg`.';
    throw new Error(`Binary exists but is not runnable: ${binPath}. ${installHint}`);
  }
}

function parseHmsDurationToSeconds(raw: string): number {
  const trimmed = raw.trim();
  const hms = trimmed.split(':');
  if (hms.length !== 3) return 0;
  const h = Number(hms[0]);
  const m = Number(hms[1]);
  const s = Number(hms[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return 0;
  return h * 3600 + m * 60 + s;
}

function probeVideoWithFfmpeg(videoPath: string): VideoProbe {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  const probe = spawnSync(ffmpegBin, ['-hide_banner', '-i', videoPath], { encoding: 'utf8' });
  const out = `${probe.stdout || ''}\n${probe.stderr || ''}`;

  const durationMatch = out.match(/Duration:\s*([0-9:.]+)/i);
  const bitrateMatch = out.match(/bitrate:\s*([0-9]+)\s*kb\/s/i);
  const videoLine = out.split(/\r?\n/).find(line => /Stream #\d+:\d+.*Video:/i.test(line));
  const dimMatch = videoLine?.match(/,\s*(\d{2,5})x(\d{2,5})(?:[ ,])/);

  let fileBytes = 0;
  try {
    fileBytes = fs.statSync(videoPath).size;
  } catch {
    fileBytes = 0;
  }

  return {
    width: dimMatch ? Number(dimMatch[1]) : 0,
    height: dimMatch ? Number(dimMatch[2]) : 0,
    durationSec: durationMatch ? parseHmsDurationToSeconds(durationMatch[1]) : 0,
    bitRate: bitrateMatch ? Number(bitrateMatch[1]) * 1000 : 0,
    fileBytes,
  };
}

function probeVideo(videoPath: string): VideoProbe {
  const ffprobeBin = resolveBinary('ffprobe');
  if (!ffprobeBin) {
    const installHint =
      process.platform === 'win32'
        ? 'Set AGLIT_FFPROBE_PATH or install FFmpeg via `winget install Gyan.FFmpeg`.'
        : 'Set AGLIT_FFPROBE_PATH or install FFmpeg via `brew install ffmpeg`.';
    console.warn(`[probe] ffprobe missing. Falling back to ffmpeg parsing. ${installHint}`);
    return probeVideoWithFfmpeg(videoPath);
  }
  assertBinaryRunnable(ffprobeBin);

  const raw = execFileSync(
    ffprobeBin,
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', videoPath],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(raw) as AnyRecord;
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const format = (parsed.format || {}) as AnyRecord;
  const videoStream = streams.find((stream: any) => stream?.codec_type === 'video') as
    | AnyRecord
    | undefined;

  const width = Number(videoStream?.width || 0);
  const height = Number(videoStream?.height || 0);
  const durationSec = Number(videoStream?.duration || format.duration || 0);
  const bitRate = Number(videoStream?.bit_rate || format.bit_rate || 0);
  const fileBytes = Number(format.size || 0);

  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    bitRate: Number.isFinite(bitRate) ? bitRate : 0,
    fileBytes: Number.isFinite(fileBytes) ? fileBytes : 0,
  };
}

function renderVerticalPolish(sourceVideoPath: string): string {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  const ext = path.extname(sourceVideoPath) || '.mp4';
  const base = path.basename(sourceVideoPath, ext);
  const outputPath = path.join(path.dirname(sourceVideoPath), `${base}-reel-final.mp4`);

  const vf = [
    'fps=30',
    'scale=1080:1920:force_original_aspect_ratio=increase',
    'crop=1080:1920',
    'eq=contrast=1.05:saturation=1.08',
    'unsharp=5:5:0.8:3:3:0.4',
    'format=yuv420p',
  ].join(',');

  execFileSync(
    ffmpegBin,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      sourceVideoPath,
      '-t',
      String(MAX_DURATION_S),
      '-vf',
      vf,
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '18',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { stdio: 'pipe' }
  );

  return outputPath;
}

function extractFirstFrame(videoPath: string, nameHint: string): string {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  fs.mkdirSync(FRAME_OUTPUT_DIR, { recursive: true });
  const safeName = nameHint.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outPath = path.join(FRAME_OUTPUT_DIR, `${safeName}-frame0.png`);

  execFileSync(
    ffmpegBin,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      videoPath,
      '-vf',
      'select=eq(n\\,0)',
      '-vframes',
      '1',
      outPath,
    ],
    { stdio: 'pipe' }
  );

  return outPath;
}

function sha256File(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildSampleTimes(durationSec: number, sampleCount: number): number[] {
  const count = Math.max(1, sampleCount);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return Array.from({ length: count }, (_, index) => index * 0.5);
  }

  const maxTime = Math.max(0, durationSec - 0.05);
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, index) => (index / (count - 1)) * maxTime);
}

function extractSampleFrames(
  videoPath: string,
  nameHint: string,
  durationSec: number
): FrameSample[] {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  fs.mkdirSync(FRAME_OUTPUT_DIR, { recursive: true });
  const safeName = nameHint.replace(/[^a-zA-Z0-9_-]/g, '_');
  const sampleTimes = buildSampleTimes(durationSec, FRAME_SAMPLE_COUNT);
  const samples: FrameSample[] = [];

  for (let index = 0; index < sampleTimes.length; index += 1) {
    const timeSec = sampleTimes[index];
    const outPath = path.join(
      FRAME_OUTPUT_DIR,
      `${safeName}-sample-${String(index).padStart(2, '0')}.png`
    );
    execFileSync(
      ffmpegBin,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        timeSec.toFixed(3),
        '-i',
        videoPath,
        '-vframes',
        '1',
        outPath,
      ],
      { stdio: 'pipe' }
    );
    samples.push({
      filePath: outPath,
      timeSec,
      sha256: sha256File(outPath),
    });
  }

  return samples;
}

function detectSceneChanges(videoPath: string): number {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);
  const probe = spawnSync(
    ffmpegBin,
    [
      '-hide_banner',
      '-i',
      videoPath,
      '-filter:v',
      "select='gt(scene,0.20)',showinfo",
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' }
  );
  const combined = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  const matches = combined.match(/showinfo/g) || [];
  return matches.length;
}

function analyzeFrameDynamics(
  videoPath: string,
  nameHint: string,
  durationSec: number
): FrameDiagnostics {
  const sampleFrames = extractSampleFrames(videoPath, nameHint, durationSec);
  const uniqueFrameHashes = new Set(sampleFrames.map(frame => frame.sha256)).size;
  const sceneChanges = detectSceneChanges(videoPath);
  const meetsMinimum =
    uniqueFrameHashes >= Math.min(MIN_UNIQUE_FRAMES, sampleFrames.length) &&
    sceneChanges >= MIN_SCENE_CHANGES;

  return {
    sampleFrames,
    uniqueFrameHashes,
    sceneChanges,
    minUniqueFrameHashes: MIN_UNIQUE_FRAMES,
    minSceneChanges: MIN_SCENE_CHANGES,
    meetsMinimum,
  };
}

function buildDefaultPrompt(): string {
  return [
    'Create a premium Instagram Reel ad for Aglit AI and return a real downloadable MP4.',
    '',
    'Hard requirements:',
    '- Use create-chat execution only (this run is delegated via p1_chat).',
    '- Real generated media only. Never stitch screenshots into a fake reel.',
    '- 9:16 vertical output, 10-12 seconds, documentary realism.',
    '- Story beats: chaos -> automation -> finished work -> clean CTA-safe ending frame.',
    '- Use custom_web_chatgpt for image generation/edit, then custom_web_grok imagine with imagineType="video".',
    '- In Grok imagine call, set downloadResult=true and return absolute downloaded MP4 file path.',
    '- If blocked by login/readiness, return needsUserAction with exact reason.',
    '',
    'Creative direction:',
    '- Founder overwhelmed at desk in first beat, practical modern office, realistic lighting.',
    '- Transition to calm and control as Aglit finishes tasks.',
    '- No fake UI overlays, no floating holograms, no random logos, no watermark, no on-screen captions.',
    '- Keep visual identity grounded and premium; avoid generic AI-slop aesthetics.',
    '',
    'Final response format:',
    '1) RESULT: success|needsUserAction',
    '2) VIDEO_PATH: /absolute/path/to/file.mp4 (if success)',
    '3) QUALITY_NOTE: one concise line',
  ].join('\n');
}

function extractSessionIdFromSend(rawResult: any): string | null {
  const direct = rawResult?._meta?.sessionId;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const nested = rawResult?._meta?.result?.sessionId;
  if (typeof nested === 'string' && nested.trim()) return nested.trim();

  const text = rawResult?.content?.[0]?.text;
  if (typeof text === 'string') {
    const m = text.match(/session\s+([a-zA-Z0-9_-]+)/i);
    if (m?.[1]) return m[1];
  }
  return null;
}

function extractToolExecutionId(text: string): string | null {
  const match = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  return match?.[1] || null;
}

function extractToolUseFilePath(
  waitRawResult: any,
  waitResponse: string | undefined
): string | null {
  const direct = waitRawResult?._meta?.result?.toolUseFilePath;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const text = waitResponse || '';
  const match = text.match(/toolUseFile:\s*(.+)/i);
  if (match?.[1]) return match[1].trim();
  return null;
}

function extractSessionIdFromText(text: string): string | null {
  const patterns = [
    /session\\s+([a-zA-Z0-9_-]+)/i,
    /queued\\s+for\\s+session\\s+([a-zA-Z0-9_-]+)/i,
    /session\\s+id:\\s*([a-zA-Z0-9_-]+)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractSessionIdFromUnknown(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return extractSessionIdFromText(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractSessionIdFromUnknown(item);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    const obj = value as AnyRecord;
    const direct =
      (typeof obj.sessionId === 'string' && obj.sessionId) ||
      (typeof obj.session_id === 'string' && obj.session_id) ||
      (typeof obj.id === 'string' && /^reel-|^chat-|^cx-|^session-|^[a-z0-9-]{8,}$/i.test(obj.id)
        ? obj.id
        : null);
    if (direct) return direct;
    for (const nested of Object.values(obj)) {
      const found = extractSessionIdFromUnknown(nested);
      if (found) return found;
    }
  }
  return null;
}

async function waitForDeferredToolResult(
  agentId: string,
  toolExecutionId: string
): Promise<{
  waitRawResult: any;
  deferredPayload: any;
}> {
  let lastError = '';
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const waitResult = await harness.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: 300,
        tool_execution_id: toolExecutionId,
        poll_interval_ms: 1000,
      } as AnyRecord,
      agentId,
      {
        sessionId: REEL_SESSION_ID,
        timeout: 6 * 60_000,
        reason: `Wait deferred tool ${toolExecutionId} (${attempt}/4)`,
      }
    );

    if (!waitResult.success) {
      lastError = waitResult.error || waitResult.response || 'wait failed';
      const retryable =
        /still running in the background/i.test(lastError) ||
        /deferred tool execution exceeded recovery timeout/i.test(lastError);
      if (retryable && attempt < 4) {
        await sleep(5000);
        continue;
      }
      throw new Error(lastError);
    }

    const toolUsePath = extractToolUseFilePath(waitResult.rawResult, waitResult.response);
    if (toolUsePath && fs.existsSync(toolUsePath)) {
      try {
        const record = JSON.parse(fs.readFileSync(toolUsePath, 'utf8')) as AnyRecord;
        return { waitRawResult: waitResult.rawResult, deferredPayload: record };
      } catch {
        // fall through to raw wait result path
      }
    }

    return { waitRawResult: waitResult.rawResult, deferredPayload: waitResult.rawResult };
  }

  throw new Error(lastError || 'Unable to resolve deferred tool result.');
}

function isCustomToolAction(exec: ToolExecution, toolName: string, action?: string): boolean {
  if (exec.toolName !== 'p1_custom') return false;
  const args = exec.arguments || {};
  if (String(args.action || '') !== 'invoke') return false;
  if (String(args.x_aglit_tool_name || '') !== toolName) return false;
  if (!action) return true;
  const payload = (args.payload || {}) as AnyRecord;
  return String(payload.action || '') === action;
}

function collectStringLeaves(value: unknown, sink: string[]): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) sink.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringLeaves(item, sink);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as AnyRecord)) collectStringLeaves(item, sink);
  }
}

function extractVideoPathFromExecution(exec: ToolExecution): string | null {
  const candidates = new Set<string>();
  collectVideoPathCandidates(exec.result, candidates);
  collectVideoPathCandidates(exec.arguments, candidates);
  return resolveExistingVideoPath(candidates);
}

function isRemoteVideoUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return /\.(mp4|mov|webm)$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function extractVideoUrlFromExecution(exec: ToolExecution): string | null {
  const leaves: string[] = [];
  collectStringLeaves(exec.result, leaves);
  collectStringLeaves(exec.arguments, leaves);

  const urls: string[] = [];
  for (const leaf of leaves) {
    const trimmed = leaf.trim();
    if (!trimmed) continue;

    if (isRemoteVideoUrl(trimmed)) {
      urls.push(trimmed);
    }

    const matches = trimmed.match(/https?:\/\/[^\s"'`<>]+/gi) || [];
    for (const raw of matches) {
      const candidate = raw.replace(/[),.;]+$/g, '');
      if (isRemoteVideoUrl(candidate)) {
        urls.push(candidate);
      }
    }
  }

  const unique = Array.from(new Set(urls));
  if (unique.length === 0) return null;

  unique.sort((a, b) => {
    const aPriority = a.includes('imagine-public.x.ai') ? 0 : 1;
    const bPriority = b.includes('imagine-public.x.ai') ? 0 : 1;
    return aPriority - bPriority;
  });

  return unique[0] || null;
}

function getSessionDownloadsDir(agentId: string, sessionId: string): string {
  return path.join(resolveUserDataPath(), 'agents', agentId, 'sessions', sessionId, 'downloads');
}

async function downloadVideoToSession(
  agentId: string,
  sessionId: string,
  videoUrl: string
): Promise<string | null> {
  if (!isRemoteVideoUrl(videoUrl)) return null;

  const downloadsDir = getSessionDownloadsDir(agentId, sessionId);
  fs.mkdirSync(downloadsDir, { recursive: true });

  let fileName = 'recovered-grok-video.mp4';
  try {
    const parsed = new URL(videoUrl);
    const baseName = path.basename(parsed.pathname);
    if (baseName && /\.(mp4|mov|webm)$/i.test(baseName)) {
      fileName = baseName;
    }
  } catch {
    // Keep fallback filename.
  }

  const outputPath = path.join(downloadsDir, `recovered-${Date.now()}-${fileName}`);
  const response = await fetch(videoUrl);
  if (!response.ok) {
    throw new Error(`Remote video download failed (${response.status}): ${videoUrl}`);
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(outputPath, bytes);

  const size = fs.statSync(outputPath).size;
  if (size < MIN_VIDEO_BYTES) {
    throw new Error(
      `Downloaded remote video is too small (${size} bytes < ${MIN_VIDEO_BYTES}): ${outputPath}`
    );
  }

  return outputPath;
}

type ToolUseRecord = {
  request?: AnyRecord;
  response?: AnyRecord;
  metadata?: AnyRecord;
  timestamp?: string;
};

function readToolUseRecords(agentId: string, sessionId: string): ToolUseRecord[] {
  const toolUseDir = path.join(
    resolveUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    'tool-use'
  );
  if (!fs.existsSync(toolUseDir)) return [];

  let files: string[] = [];
  try {
    files = fs
      .readdirSync(toolUseDir)
      .filter(name => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }

  const records: ToolUseRecord[] = [];
  for (const file of files) {
    const fullPath = path.join(toolUseDir, file);
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as ToolUseRecord;
      records.push(parsed);
    } catch {
      // continue
    }
  }
  return records;
}

function scanToolUseRecovery(
  agentId: string,
  sessionId: string
): {
  videoPath: string | null;
  streamIds: string[];
  remoteUrls: string[];
} {
  const records = readToolUseRecords(agentId, sessionId);
  if (records.length === 0) {
    return { videoPath: null, streamIds: [], remoteUrls: [] };
  }

  const streamIds = new Set<string>();
  const remoteUrls = new Set<string>();

  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    const pathCandidates = new Set<string>();
    collectVideoPathCandidates(record, pathCandidates);
    const existingPath = resolveExistingVideoPath(pathCandidates);
    if (existingPath) {
      return {
        videoPath: existingPath,
        streamIds: Array.from(streamIds),
        remoteUrls: Array.from(remoteUrls),
      };
    }

    collectDownloadStreamIds(record, streamIds);

    const requestArgs = (record.request?.arguments || {}) as AnyRecord;
    const maybeUrl = requestArgs.url;
    if (typeof maybeUrl === 'string' && isRemoteVideoUrl(maybeUrl)) {
      remoteUrls.add(maybeUrl);
    }
  }

  return {
    videoPath: null,
    streamIds: Array.from(streamIds),
    remoteUrls: Array.from(remoteUrls),
  };
}

async function pollDownloadStream(
  agentId: string,
  sessionId: string,
  streamId: string
): Promise<{ videoPath: string | null; notFound: boolean }> {
  const poll = await harness.executeTool(
    'p1_browser',
    {
      action: 'check_download_progress',
      streamId,
      x_aglit_ai_tool_reason: `reel_recovery_poll_${streamId}`,
    } as AnyRecord as any,
    agentId,
    {
      sessionId,
      timeout: 90_000,
      reason: `Recover browser download stream ${streamId}`,
    }
  );

  const failureText = `${poll.error || ''}\n${poll.response || ''}`.trim();
  if (!poll.success) {
    const notFound = /download with stream id .* not found/i.test(failureText);
    return { videoPath: null, notFound };
  }

  const pathCandidates = new Set<string>();
  collectVideoPathCandidates(poll.rawResult, pathCandidates);
  if (poll.response) {
    collectVideoPathCandidates(poll.response, pathCandidates);
  }
  const videoPath = resolveExistingVideoPath(pathCandidates);
  if (videoPath) {
    return { videoPath, notFound: false };
  }

  return { videoPath: null, notFound: false };
}

function containsNeedsUserAction(messages: string[]): string | null {
  const tailMessages = messages.slice(-4);
  const tail = tailMessages.join('\n');
  const tailLower = tail.toLowerCase();

  const explicitNeedsAction =
    /(^|\n)\s*result\s*:\s*needsuseraction\b/i.test(tail) ||
    /(^|\n)\s*status\s*:\s*needs[_\s-]*user[_\s-]*action\b/i.test(tail) ||
    /(^|\n)\s*needs[_\s-]*user[_\s-]*action\s*:\s*(true|yes|1)\b/i.test(tail) ||
    /"needsUserAction"\s*:\s*true/i.test(tail);

  if (explicitNeedsAction) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'needsUserAction signaled by delegated run';
  }
  if (tailLower.includes('not_logged_in_or_blocked') || tailLower.includes('login required')) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'Login is required in a target web tool.';
  }
  if (
    tailLower.includes('token has expired') ||
    tailLower.includes('authentication expired') ||
    tailLower.includes('authentication_error') ||
    tailLower.includes('please run /login')
  ) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'Provider authentication expired. Re-login required.';
  }
  if (
    tailLower.includes('401 unauthorized') ||
    tailLower.includes('missing bearer or basic authentication') ||
    (tailLower.includes('codex error') && tailLower.includes('api.openai.com/v1/responses'))
  ) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'Provider authentication missing or unauthorized.';
  }
  if (
    tailLower.includes('usage limit reached') ||
    tailLower.includes("you've hit your limit") ||
    tailLower.includes('you hit your limit') ||
    tailLower.includes('hit your limit') ||
    tailLower.includes('provider_quota_exceeded') ||
    tailLower.includes('purchase more credits')
  ) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'Provider usage quota exceeded.';
  }
  if (
    tailLower.includes('exited without returning a response') ||
    tailLower.includes('provider error')
  ) {
    const snippet = tailMessages.join('\n').trim();
    return snippet || 'Provider failed to return a response.';
  }
  return null;
}

function resolveUserDataPath(): string {
  if (process.env.AGLIT_USER_DATA_PATH?.trim()) {
    return process.env.AGLIT_USER_DATA_PATH.trim();
  }

  const home = os.homedir();
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Aglit AI (Dev)');
    case 'win32':
      return path.join(
        process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
        'Aglit AI (Dev)'
      );
    default:
      return path.join(home, '.config', 'Aglit AI (Dev)');
  }
}

function findSessionVideoFallback(agentId: string, sessionId: string): string | null {
  const sessionPath = path.join(resolveUserDataPath(), 'agents', agentId, 'sessions', sessionId);
  if (!fs.existsSync(sessionPath)) return null;

  const queue: string[] = [sessionPath];
  let best: { filePath: string; mtimeMs: number; size: number } | null = null;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
        continue;
      }
      if (!/\.(mp4|mov|webm)$/i.test(entry.name)) continue;
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size < MIN_VIDEO_BYTES) continue;
        if (
          !best ||
          st.mtimeMs > best.mtimeMs ||
          (st.mtimeMs === best.mtimeMs && st.size > best.size)
        ) {
          best = { filePath: full, mtimeMs: st.mtimeMs, size: st.size };
        }
      } catch {
        // ignore
      }
    }
  }

  return best?.filePath || null;
}

function scoreQuality(params: {
  probe: VideoProbe;
  usedRealChain: boolean;
  frameDiagnostics: FrameDiagnostics;
}): {
  score: number;
  checks: Record<string, { points: number; detail: string }>;
} {
  const checks: Record<string, { points: number; detail: string }> = {};
  let score = 0;

  if (params.usedRealChain) {
    checks.real_chain = {
      points: 2,
      detail: 'Detected ChatGPT generate/edit + Grok imagine tool chain.',
    };
    score += 2;
  } else {
    checks.real_chain = {
      points: 0,
      detail: 'Missing complete generation chain evidence.',
    };
  }

  const { width, height, durationSec, bitRate, fileBytes } = params.probe;
  const aspect = height > 0 ? width / height : 0;
  const near916 = aspect > 0.52 && aspect < 0.59;

  if (width >= 1080 && height >= 1920 && near916) {
    checks.format = {
      points: 2,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (Reel-ready).`,
    };
    score += 2;
  } else if (width >= 720 && height >= 1280 && near916) {
    checks.format = {
      points: 1,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (acceptable).`,
    };
    score += 1;
  } else {
    checks.format = {
      points: 0,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (not vertical-ready).`,
    };
  }

  if (durationSec >= 8 && durationSec <= 12.5) {
    checks.duration = { points: 2, detail: `${durationSec.toFixed(2)}s (target pacing).` };
    score += 2;
  } else if (durationSec >= 6 && durationSec <= 15) {
    checks.duration = { points: 1, detail: `${durationSec.toFixed(2)}s (usable pacing).` };
    score += 1;
  } else {
    checks.duration = { points: 0, detail: `${durationSec.toFixed(2)}s (off target).` };
  }

  if (bitRate >= 2_500_000) {
    checks.bitrate = { points: 2, detail: `${Math.round(bitRate / 1000)} kbps (high fidelity).` };
    score += 2;
  } else if (bitRate >= 1_500_000) {
    checks.bitrate = { points: 1, detail: `${Math.round(bitRate / 1000)} kbps (acceptable).` };
    score += 1;
  } else {
    checks.bitrate = { points: 0, detail: `${Math.round(bitRate / 1000)} kbps (too compressed).` };
  }

  const minUniqueFrames = Math.min(
    params.frameDiagnostics.minUniqueFrameHashes,
    params.frameDiagnostics.sampleFrames.length
  );
  if (params.frameDiagnostics.meetsMinimum) {
    checks.frame_dynamics = {
      points: 2,
      detail: `uniqueFrames=${params.frameDiagnostics.uniqueFrameHashes}/${params.frameDiagnostics.sampleFrames.length}, sceneChanges=${params.frameDiagnostics.sceneChanges} (minimum met).`,
    };
    score += 2;
  } else if (
    params.frameDiagnostics.uniqueFrameHashes >= Math.max(2, minUniqueFrames - 1) &&
    params.frameDiagnostics.sceneChanges >= Math.max(0, params.frameDiagnostics.minSceneChanges - 1)
  ) {
    checks.frame_dynamics = {
      points: 1,
      detail: `uniqueFrames=${params.frameDiagnostics.uniqueFrameHashes}/${params.frameDiagnostics.sampleFrames.length}, sceneChanges=${params.frameDiagnostics.sceneChanges} (borderline).`,
    };
    score += 1;
  } else {
    checks.frame_dynamics = {
      points: 0,
      detail: `uniqueFrames=${params.frameDiagnostics.uniqueFrameHashes}/${params.frameDiagnostics.sampleFrames.length}, sceneChanges=${params.frameDiagnostics.sceneChanges} (too static).`,
    };
  }

  checks.file_size = {
    points: 0,
    detail:
      fileBytes >= MIN_VIDEO_BYTES
        ? `${Math.round(fileBytes / 1024)} KiB (meets minimum bytes).`
        : `${Math.round(fileBytes / 1024)} KiB (below minimum bytes).`,
  };

  return { score, checks };
}

async function ensureAgent(): Promise<{ id: string; created: boolean }> {
  if (REEL_AGENT_ID) {
    return { id: REEL_AGENT_ID, created: false };
  }

  const created = await harness.createTestAgent({
    name: `reel-create-chat-${Date.now().toString(36)}`,
    provider: REEL_PROVIDER,
    hidden: false,
    toolIds: [
      'p1_chat',
      'p1_custom',
      'p1_browser',
      'p1_desktop',
      'p1_file',
      'p1_system',
      'p1_todo',
    ],
    systemPrompt: [
      'You are a senior performance ad editor for Aglit AI.',
      'Create real generated media only (never screenshot montages).',
      'Use custom_web_chatgpt generate+edit for keyframe prep and custom_web_grok imagine for final video.',
      'If blocked by login/readiness, return needsUserAction with exact reason.',
      'When successful, return an absolute downloaded video path and a short quality note.',
    ].join(' '),
  });

  return { id: created.id, created: true };
}

async function sendDelegatedPrompt(agentId: string): Promise<string> {
  const args: AnyRecord = {
    action: 'send_message',
    agent_id: agentId,
    provider: REEL_PROVIDER,
    message: REEL_PROMPT,
    enable_agent_mode: true,
    await_response: false,
  };
  if (USE_EXISTING_SESSION) {
    args.session_id = REEL_SESSION_ID;
  }

  const sendResult = await harness.executeTool('p1_chat', args as any, agentId, {
    sessionId: REEL_SESSION_ID,
    timeout: 120_000,
    reason: 'Create-chat delegated Aglit Reel production',
  });

  if (!sendResult.success) {
    const errorText = sendResult.error || sendResult.response || 'p1_chat send_message failed';
    const deferredId = extractToolExecutionId(errorText);
    if (!deferredId) {
      throw new Error(errorText);
    }
    const deferred = await waitForDeferredToolResult(agentId, deferredId);
    const resolvedFromDeferred =
      extractSessionIdFromUnknown(deferred.waitRawResult) ||
      extractSessionIdFromUnknown(deferred.deferredPayload);
    if (!resolvedFromDeferred) {
      throw new Error(
        `Deferred send_message completed but session ID was not found (toolExecutionId=${deferredId}).`
      );
    }
    return resolvedFromDeferred;
  }

  const metaError =
    sendResult.rawResult?._meta?.agentToolError === true
      ? String(sendResult.rawResult?._meta?.error || sendResult.response || '').trim()
      : '';
  if (metaError) {
    throw new Error(`p1_chat agent tool error: ${metaError}`);
  }

  const resolved =
    sendResult.sessionId ||
    extractSessionIdFromSend(sendResult.rawResult) ||
    extractSessionIdFromUnknown(sendResult.rawResult) ||
    (USE_EXISTING_SESSION ? REEL_SESSION_ID : null);

  if (!resolved) {
    throw new Error('Unable to resolve delegated session ID from send_message result.');
  }

  return resolved;
}

async function waitForVideo(
  agentId: string,
  sessionId: string
): Promise<{
  videoPath: string;
  toolExecutions: ToolExecution[];
  assistantMessages: string[];
}> {
  const start = Date.now();
  let lastToolCount = -1;
  let lastAssistantCount = -1;
  let latestExecutions: ToolExecution[] = [];
  let latestAssistantMessages: string[] = [];
  const candidateRemoteUrls = new Set<string>();
  const candidateDownloadStreamIds = new Set<string>();
  const attemptedRemoteUrls = new Set<string>();
  const missingDownloadStreamIds = new Set<string>();
  const lastStreamPollAt = new Map<string, number>();

  while (Date.now() - start < RUN_TIMEOUT_MS) {
    let toolExecutions: ToolExecution[] = [];
    let messages: any[] = [];
    try {
      const chat = await harness.getChat(sessionId, { agentId });
      const conversation = (chat as any).conversation || {};
      toolExecutions = Array.isArray(conversation.toolExecutions)
        ? (conversation.toolExecutions as ToolExecution[])
        : [];
      messages = Array.isArray(conversation.messages) ? conversation.messages : [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/session not found/i.test(message) || /timed out/i.test(message)) {
        await sleep(POLL_MS);
        continue;
      }
      throw error;
    }

    const assistantMessages = messages
      .filter((m: any) => m?.role === 'assistant')
      .map((m: any) => {
        if (typeof m?.content === 'string') return m.content;
        try {
          return JSON.stringify(m?.content);
        } catch {
          return String(m?.content || '');
        }
      })
      .filter((text: string) => text.trim().length > 0);

    latestExecutions = toolExecutions;
    latestAssistantMessages = assistantMessages;

    if (
      toolExecutions.length !== lastToolCount ||
      assistantMessages.length !== lastAssistantCount
    ) {
      lastToolCount = toolExecutions.length;
      lastAssistantCount = assistantMessages.length;
      console.log(
        `[poll] toolExecutions=${toolExecutions.length} assistantMessages=${assistantMessages.length}`
      );
    }

    const maybeNeedsAction = containsNeedsUserAction(assistantMessages);
    if (maybeNeedsAction) {
      throw new Error(`Delegated run reported needsUserAction: ${maybeNeedsAction}`);
    }

    for (const execution of toolExecutions) {
      const videoPath = extractVideoPathFromExecution(execution);
      if (videoPath) {
        return {
          videoPath,
          toolExecutions,
          assistantMessages,
        };
      }

      const remoteUrl = extractVideoUrlFromExecution(execution);
      if (remoteUrl) {
        candidateRemoteUrls.add(remoteUrl);
      }

      collectDownloadStreamIds(execution.result, candidateDownloadStreamIds);
      collectDownloadStreamIds(execution.arguments, candidateDownloadStreamIds);
    }

    const toolUseRecovery = scanToolUseRecovery(agentId, sessionId);
    if (toolUseRecovery.videoPath) {
      return {
        videoPath: toolUseRecovery.videoPath,
        toolExecutions,
        assistantMessages,
      };
    }
    for (const streamId of toolUseRecovery.streamIds) {
      candidateDownloadStreamIds.add(streamId);
    }
    for (const remoteUrl of toolUseRecovery.remoteUrls) {
      candidateRemoteUrls.add(remoteUrl);
    }

    const now = Date.now();
    for (const streamId of candidateDownloadStreamIds) {
      if (missingDownloadStreamIds.has(streamId)) continue;
      const lastPoll = lastStreamPollAt.get(streamId) || 0;
      if (now - lastPoll < POLL_MS) continue;
      lastStreamPollAt.set(streamId, now);

      try {
        const poll = await pollDownloadStream(agentId, sessionId, streamId);
        if (poll.videoPath) {
          return {
            videoPath: poll.videoPath,
            toolExecutions,
            assistantMessages,
          };
        }
        if (poll.notFound) {
          missingDownloadStreamIds.add(streamId);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.log(`[poll] stream recovery failed (${streamId}): ${message}`);
      }
    }

    for (const remoteUrl of candidateRemoteUrls) {
      if (attemptedRemoteUrls.has(remoteUrl)) continue;
      attemptedRemoteUrls.add(remoteUrl);
      try {
        const recoveredPath = await downloadVideoToSession(agentId, sessionId, remoteUrl);
        if (recoveredPath) {
          return {
            videoPath: recoveredPath,
            toolExecutions,
            assistantMessages,
          };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.log(`[poll] remote download fallback failed: ${message}`);
      }
    }

    const fallback = findSessionVideoFallback(agentId, sessionId);
    if (fallback) {
      return {
        videoPath: fallback,
        toolExecutions,
        assistantMessages,
      };
    }

    await sleep(POLL_MS);
  }

  const tail = latestAssistantMessages.slice(-4).join('\n').trim();
  throw new Error(
    [
      `Timed out after ${Math.round(RUN_TIMEOUT_MS / 1000)}s waiting for downloaded video.`,
      `Last tool execution count: ${latestExecutions.length}.`,
      `Remote video URL candidates seen: ${candidateRemoteUrls.size}.`,
      `Download stream IDs seen: ${candidateDownloadStreamIds.size}.`,
      tail ? `Last assistant messages:\n${tail}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  );
}

function maybeOpenChatSession(agentId: string, sessionId: string): void {
  if (!OPEN_CHAT_SESSION) return;
  spawnSync(
    'node',
    [
      'packages/desktop-app/scripts/open-chat-session.js',
      '--agentId',
      agentId,
      '--sessionId',
      sessionId,
      '--mode',
      'voice',
    ],
    { stdio: 'inherit' }
  );
}

async function main(): Promise<void> {
  console.log('🧪 create-chat reel E2E');
  console.log('Provider:', REEL_PROVIDER);
  console.log('Requested session:', REEL_SESSION_ID);

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    throw new Error('Desktop API not available. Start dev server first (example: pnpm run dev).');
  }

  const { id: agentId, created } = await ensureAgent();
  console.log('Agent:', agentId, created ? '(temporary)' : '(existing)');

  try {
    const sessionId = await sendDelegatedPrompt(agentId);
    console.log('Delegated session:', sessionId);

    const {
      videoPath: rawVideoPath,
      toolExecutions,
      assistantMessages,
    } = await waitForVideo(agentId, sessionId);

    if (!fs.existsSync(rawVideoPath)) {
      throw new Error(`Resolved video path does not exist: ${rawVideoPath}`);
    }

    const rawFirstFramePath = extractFirstFrame(rawVideoPath, `${sessionId}-raw`);

    const finalVideoPath = SKIP_POLISH ? rawVideoPath : renderVerticalPolish(rawVideoPath);
    if (!fs.existsSync(finalVideoPath)) {
      throw new Error(`Final polished reel missing: ${finalVideoPath}`);
    }
    const finalFirstFramePath = extractFirstFrame(finalVideoPath, `${sessionId}-final`);

    const probe = probeVideo(finalVideoPath);
    const frameDiagnostics = analyzeFrameDynamics(
      finalVideoPath,
      `${sessionId}-final`,
      probe.durationSec
    );
    const usedChatgptGenerate = toolExecutions.some(exec =>
      isCustomToolAction(exec, 'custom_web_chatgpt', 'generate_image')
    );
    const usedChatgptEdit = toolExecutions.some(exec =>
      isCustomToolAction(exec, 'custom_web_chatgpt', 'edit_image')
    );
    const usedGrokImagine = toolExecutions.some(exec =>
      isCustomToolAction(exec, 'custom_web_grok', 'imagine')
    );

    const quality = scoreQuality({
      probe,
      usedRealChain: usedChatgptGenerate && usedChatgptEdit && usedGrokImagine,
      frameDiagnostics,
    });

    bestEffortOpen(finalVideoPath);
    maybeOpenChatSession(agentId, sessionId);

    const summary = {
      success: quality.score >= TARGET_QUALITY,
      agentId,
      sessionId,
      provider: REEL_PROVIDER,
      qualityTarget: TARGET_QUALITY,
      qualityScore: quality.score,
      qualityChecks: quality.checks,
      paths: {
        rawVideoPath,
        finalVideoPath,
        rawFirstFramePath,
        finalFirstFramePath,
        sampledFrames: frameDiagnostics.sampleFrames.map(frame => frame.filePath),
      },
      probe,
      frameDiagnostics: {
        uniqueFrameHashes: frameDiagnostics.uniqueFrameHashes,
        sceneChanges: frameDiagnostics.sceneChanges,
        minUniqueFrameHashes: frameDiagnostics.minUniqueFrameHashes,
        minSceneChanges: frameDiagnostics.minSceneChanges,
        meetsMinimum: frameDiagnostics.meetsMinimum,
        sampleFrames: frameDiagnostics.sampleFrames,
      },
      evidence: {
        usedChatgptGenerate,
        usedChatgptEdit,
        usedGrokImagine,
      },
      assistantTail: assistantMessages.slice(-3),
    };

    console.log(JSON.stringify(summary, null, 2));

    if (!frameDiagnostics.meetsMinimum) {
      throw new Error(
        `Frame dynamics gate failed: uniqueFrames=${frameDiagnostics.uniqueFrameHashes}/${frameDiagnostics.sampleFrames.length}, sceneChanges=${frameDiagnostics.sceneChanges}, required unique>=${frameDiagnostics.minUniqueFrameHashes}, sceneChanges>=${frameDiagnostics.minSceneChanges}`
      );
    }

    if (quality.score < TARGET_QUALITY) {
      throw new Error(
        `Quality gate failed: ${quality.score}/10 < target ${TARGET_QUALITY}/10 (final: ${finalVideoPath})`
      );
    }

    console.log('✅ PASS');
  } finally {
    if (created && !KEEP_AGENT) {
      await harness.cleanup();
    }
  }
}

main().catch(async error => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('❌ FAIL:', message);
  if (!KEEP_AGENT) {
    await harness.cleanup();
  }
  process.exit(1);
});
