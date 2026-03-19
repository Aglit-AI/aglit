/**
 * End-to-end quality scenario:
 *   ChatGPT keyframe generate -> ChatGPT keyframe edit -> Grok video generate -> Reel edit pass.
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_chatgpt/chatgpt_to_grok_aglit_reel.e2e.test.ts
 *
 * Useful env overrides:
 *   AGLIT_E2E_KEEP_AGENT=1
 *   CHATGPT_TAB_ID=<tabId>
 *   GROK_TAB_ID=<tabId>
 *   REEL_IMAGE_WAIT_MS=240000
 *   REEL_VIDEO_WAIT_MS=360000
 *   REEL_MAX_DURATION_S=12
 *   REEL_TARGET_QUALITY_SCORE=8
 *   REEL_FRAME_SAMPLE_COUNT=5
 *   REEL_MIN_UNIQUE_FRAMES=3
 *   REEL_MIN_SCENE_CHANGES=1
 *   REEL_START_IMAGE_PATH=/abs/path/to/image.png
 *   REEL_KEYFRAME_PROMPT="..."
 *   REEL_EDIT_PROMPT="..."
 *   REEL_VIDEO_PROMPT="..."
 */

import { TestHarness } from '@aglit-ai/testing';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const harness = new TestHarness();

const TOOL_TIMEOUT_MS = 12 * 60_000;
const IMAGE_WAIT_MS = readNumberEnv('REEL_IMAGE_WAIT_MS', 240_000);
const VIDEO_WAIT_MS = readNumberEnv('REEL_VIDEO_WAIT_MS', 360_000);
const TOOL_WAIT_SECONDS = 300;
const DEFERRED_WAIT_MAX_ATTEMPTS = 4;
const DEFERRED_WAIT_RETRY_DELAY_MS = 5000;
const REEL_MAX_DURATION_S = readNumberEnv('REEL_MAX_DURATION_S', 12);
const REEL_TARGET_QUALITY_SCORE = readNumberEnv('REEL_TARGET_QUALITY_SCORE', 8);
const MIN_EXPECTED_VIDEO_BYTES = readNumberEnv('REEL_MIN_VIDEO_BYTES', 700_000);
const FRAME_SAMPLE_COUNT = Math.max(3, Math.floor(readNumberEnv('REEL_FRAME_SAMPLE_COUNT', 5)));
const MIN_UNIQUE_FRAMES = Math.max(2, Math.floor(readNumberEnv('REEL_MIN_UNIQUE_FRAMES', 3)));
const MIN_SCENE_CHANGES = Math.max(1, Math.floor(readNumberEnv('REEL_MIN_SCENE_CHANGES', 1)));

const SESSION_ID = `aglit-reel-e2e-${Date.now().toString(36)}`;
const KEEP_AGENT = process.env.AGLIT_E2E_KEEP_AGENT === '1';

const CREATIVE_PLAN = {
  title: 'Aglit AI Reel - Receipts, Not Hype',
  targetPlatform: 'Instagram Reels',
  targetAspectRatio: '9:16',
  targetLengthSec: REEL_MAX_DURATION_S,
  shotPlan: [
    '0-2s: overloaded founder at desk, messy tabs, urgency and stress',
    '2-6s: Aglit automation sequence, tasks complete, tabs collapse, calm starts',
    '6-10s: finished outputs visible, founder focused and confident',
    '10-12s: clean end frame for CTA-safe composition (no hardcoded text)',
  ],
  editPlan: [
    'normalize to 30fps for smooth mobile playback',
    'scale+crop to 1080x1920 vertical frame',
    'light contrast/saturation polish',
    'subtle sharpening pass to recover detail',
    'trim to Reel-friendly duration and encode with faststart',
  ],
};

const DEFAULT_KEYFRAME_PROMPT =
  'Photorealistic cinematic keyframe for a vertical 9:16 Instagram Reel ad for Aglit AI. Scene: exhausted founder at a real desk with scattered notes and too many browser tabs, natural morning light through a window, realistic skin and textures, premium advertising look, blue brand accents, no futuristic holograms, no fake UI text, no watermark.';

const DEFAULT_EDIT_PROMPT =
  'Edit this keyframe for premium ad quality: keep it photorealistic, tighten composition for vertical 9:16 framing, improve subject separation, clean visual clutter that distracts from story, boost contrast slightly, preserve natural skin, remove weird artifacts, keep brand-blue accents subtle and believable.';

const DEFAULT_VIDEO_PROMPT =
  'Use the provided start image and generate a premium vertical 9:16 advertisement video for Aglit AI. Duration around 10-12 seconds. Shot 1 (0-2s): stressed founder with overloaded workflow. Shot 2 (2-6s): workflow transforms as automation completes tasks and closes tab chaos. Shot 3 (6-10s): calm confident founder with finished outputs. Final moment (10-12s): clean composition for CTA overlay. Documentary realism, smooth cinematic camera motion, realistic lighting, no anime look, no glitch effects, no random logos, no watermarks, no on-screen text.';

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function extractFullOutputFilePath(text: string): string | undefined {
  const match = text.match(/📁 Full output:\s*(.+)/);
  if (!match?.[1]) return undefined;
  const cleaned = match[1]
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/["'`)\]}.,;:]+$/g, '')
    .trim();
  return cleaned || undefined;
}

function tryLoadFullOutputText(text: string): string | undefined {
  const filePath = extractFullOutputFilePath(text);
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as any;
    const fromContent = parsed?.response?.content?.[0]?.text;
    if (typeof fromContent === 'string' && fromContent.trim()) {
      return fromContent;
    }
  } catch {
    // ignore
  }
  return undefined;
}

function normalizeParsedResult(parsed: any, depth = 0): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const rawText = stripExecutionIdSuffix(parsed).trim();
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    if (depth < 4) {
      const fullOutputText = tryLoadFullOutputText(rawText);
      if (fullOutputText) {
        return normalizeParsedResult(fullOutputText, depth + 1);
      }
    }
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  let current: any = normalizeParsedResult(parsed);
  for (let i = 0; i < 6; i += 1) {
    if (current && typeof current === 'object' && 'result' in current) {
      const next = normalizeParsedResult((current as any).result);
      if (next === current) break;
      current = next;
      continue;
    }
    if (typeof current === 'string') {
      const next = normalizeParsedResult(current);
      if (next === current) break;
      current = next;
      continue;
    }
    break;
  }
  return current;
}

function extractDownloadedImagePath(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any).downloadedImagePath;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    const attachments = (value as any).attachments;
    if (Array.isArray(attachments)) {
      for (const entry of attachments) {
        if (typeof entry === 'string' && entry.trim()) {
          return entry.trim();
        }
      }
    }
    if ('result' in (value as any)) {
      const nestedPath = extractDownloadedImagePath((value as any).result);
      if (nestedPath) return nestedPath;
    }
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedPath = extractDownloadedImagePath(nested);
    if (nestedPath) return nestedPath;
  }

  const patterns = [
    /"downloadedImagePath"\s*:\s*"((?:\\.|[^"\\])+)"/,
    /\\"downloadedImagePath\\"\s*:\s*\\"((?:\\\\.|[^"\\])+)\\"/,
    /downloadedImagePath[^:\n]*:\s*["']([^"'\n]+)["']/,
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (!match?.[1]) continue;
    let decoded = match[1];
    try {
      decoded = JSON.parse(`"${decoded.replace(/"/g, '\\"')}"`);
    } catch {
      decoded = decoded.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    const trimmed = decoded.trim();
    if (trimmed) return trimmed;
  }

  return undefined;
}

function extractDownloadedVideoPath(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any)?.data?.downloadedResult?.filePath;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    const attachments = (value as any).attachments;
    if (Array.isArray(attachments)) {
      for (const entry of attachments) {
        if (typeof entry === 'string' && entry.trim()) {
          return entry.trim();
        }
      }
    }
    if ('result' in (value as any)) {
      const nested = extractDownloadedVideoPath((value as any).result);
      if (nested) return nested;
    }
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedPath = extractDownloadedVideoPath(nested);
    if (nestedPath) return nestedPath;
  }
  const match = value.match(/"filePath"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (!match?.[1]) return undefined;
  return match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
}

function extractVideoResultUrl(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any)?.data?.result?.url;
    if (typeof direct === 'string' && /^https?:\/\//i.test(direct.trim())) {
      return direct.trim();
    }
    if ('result' in (value as any)) {
      const nested = extractVideoResultUrl((value as any).result);
      if (nested) return nested;
    }
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedUrl = extractVideoResultUrl(nested);
    if (nestedUrl) return nestedUrl;
  }
  const match = value.match(/https?:\/\/[^\s"']+\.mp4(?:\?[^\s"']*)?/i);
  return match?.[0];
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) {
    return metaPath.trim();
  }
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) {
    return textPathMatch[1].trim();
  }
  return undefined;
}

async function waitForDeferredToolResult(
  testAgentId: string,
  toolExecutionId: string
): Promise<any> {
  let waitResult:
    | {
        success: boolean;
        error?: string;
        response: string;
        rawResult?: any;
      }
    | undefined;

  for (let attempt = 1; attempt <= DEFERRED_WAIT_MAX_ATTEMPTS; attempt += 1) {
    waitResult = await harness.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: TOOL_WAIT_SECONDS,
        tool_execution_id: toolExecutionId,
        poll_interval_ms: 1000,
      } as any,
      testAgentId,
      {
        timeout: TOOL_TIMEOUT_MS,
        sessionId: SESSION_ID,
        reason: `Wait for deferred custom tool execution ${toolExecutionId} (attempt ${attempt}/${DEFERRED_WAIT_MAX_ATTEMPTS})`,
      }
    );

    if (waitResult.success) break;

    const waitError = waitResult.error || waitResult.response || 'wait failed';
    const retryable =
      /deferred tool execution exceeded recovery timeout/i.test(waitError) ||
      /still running in the background/i.test(waitError);
    if (!retryable || attempt >= DEFERRED_WAIT_MAX_ATTEMPTS) {
      throw new Error(waitError);
    }
    await new Promise(resolve => setTimeout(resolve, DEFERRED_WAIT_RETRY_DELAY_MS));
  }

  if (!waitResult?.success) {
    throw new Error(waitResult?.error || waitResult?.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }

  return unwrapNestedResult(responseText);
}

async function waitForFile(filePath: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return fs.existsSync(filePath);
}

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function bestEffortOpen(filePath: string) {
  try {
    execFileSync('open', [filePath], { stdio: 'ignore' });
  } catch {
    // ignore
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

  throw new Error(
    `Required binary not found: ${bin}. Set ${envVar} or install FFmpeg so ${bin} is on PATH. ${installHint}`
  );
}

function assertBinaryRunnable(binPath: string) {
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

  const parsed = JSON.parse(raw) as any;
  const videoStream = Array.isArray(parsed?.streams)
    ? parsed.streams.find((stream: any) => stream?.codec_type === 'video')
    : null;

  const width = Number(videoStream?.width || 0);
  const height = Number(videoStream?.height || 0);
  const durationSec = Number(videoStream?.duration || parsed?.format?.duration || 0);
  const bitRate = Number(videoStream?.bit_rate || parsed?.format?.bit_rate || 0);
  const fileBytes = Number(parsed?.format?.size || 0);

  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    bitRate: Number.isFinite(bitRate) ? bitRate : 0,
    fileBytes: Number.isFinite(fileBytes) ? fileBytes : 0,
  };
}

function renderFinalReel(sourceVideoPath: string): string {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  const sourceExt = path.extname(sourceVideoPath) || '.mp4';
  const sourceBase = path.basename(sourceVideoPath, sourceExt);
  const finalPath = path.join(path.dirname(sourceVideoPath), `${sourceBase}-aglit-reel-final.mp4`);

  const filterGraph = [
    'fps=30',
    'scale=1080:1920:force_original_aspect_ratio=increase',
    'crop=1080:1920',
    'eq=contrast=1.05:saturation=1.08',
    'unsharp=5:5:0.8:3:3:0.4',
    'format=yuv420p',
  ].join(',');

  try {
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
        String(REEL_MAX_DURATION_S),
        '-vf',
        filterGraph,
        '-c:v',
        'libx264',
        '-preset',
        'slow',
        '-crf',
        '18',
        '-movflags',
        '+faststart',
        finalPath,
      ],
      { stdio: 'pipe' }
    );
  } catch (error) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error
        ? String((error as any).stderr || '')
        : '';
    throw new Error(`ffmpeg edit pass failed: ${stderr || 'unknown error'}`);
  }

  return finalPath;
}

function extractFirstFrame(videoPath: string, nameHint: string): string {
  const ffmpegBin = assertBinaryAvailable('ffmpeg');
  assertBinaryRunnable(ffmpegBin);

  const outDir =
    process.env.REEL_FRAME_DIR?.trim() || path.join(process.cwd(), '.tmp', 'reel-output', 'frames');
  fs.mkdirSync(outDir, { recursive: true });
  const safeName = nameHint.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outPath = path.join(outDir, `${safeName}-frame0.png`);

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

  const outDir =
    process.env.REEL_FRAME_DIR?.trim() || path.join(process.cwd(), '.tmp', 'reel-output', 'frames');
  fs.mkdirSync(outDir, { recursive: true });
  const safeName = nameHint.replace(/[^a-zA-Z0-9_-]/g, '_');
  const sampleTimes = buildSampleTimes(durationSec, FRAME_SAMPLE_COUNT);
  const samples: FrameSample[] = [];

  for (let index = 0; index < sampleTimes.length; index += 1) {
    const timeSec = sampleTimes[index];
    const outPath = path.join(outDir, `${safeName}-sample-${String(index).padStart(2, '0')}.png`);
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

function scoreQuality(params: {
  editedImageHashChanged: boolean;
  probe: VideoProbe;
  frameDiagnostics: FrameDiagnostics;
}): {
  score: number;
  checks: Record<string, { points: number; detail: string }>;
} {
  const checks: Record<string, { points: number; detail: string }> = {};
  let score = 0;

  if (params.editedImageHashChanged) {
    checks.image_pipeline = {
      points: 2,
      detail: 'Edited keyframe differs from generated keyframe.',
    };
    score += 2;
  } else {
    checks.image_pipeline = {
      points: 0,
      detail: 'Edited keyframe is byte-identical to generated image.',
    };
  }

  const { width, height, durationSec, bitRate, fileBytes } = params.probe;
  const aspect = height > 0 ? width / height : 0;
  const near916 = aspect > 0.52 && aspect < 0.59;
  if (width >= 1080 && height >= 1920 && near916) {
    checks.format = {
      points: 2,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (9:16-ready).`,
    };
    score += 2;
  } else if (width >= 720 && height >= 1280 && near916) {
    checks.format = {
      points: 1,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (acceptable vertical).`,
    };
    score += 1;
  } else {
    checks.format = {
      points: 0,
      detail: `${width}x${height}, aspect ${aspect.toFixed(3)} (not Reel-ready).`,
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
    checks.bitrate = { points: 2, detail: `${Math.round(bitRate / 1000)} kbps (high-fidelity).` };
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
      fileBytes >= MIN_EXPECTED_VIDEO_BYTES
        ? `${Math.round(fileBytes / 1024)} KiB (meets minimum bytes).`
        : `${Math.round(fileBytes / 1024)} KiB (below minimum bytes).`,
  };

  return { score, checks };
}

function findFallbackStartImage(): string | null {
  const candidates = [
    process.env.REEL_START_IMAGE_PATH,
    'packages/types/assets/branding/icon-source.png',
    'packages/desktop-app/public/logo.png',
  ]
    .filter(Boolean)
    .map(candidate => path.resolve(String(candidate)));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function invokeCustomTool(
  testAgentId: string,
  toolName: string,
  payload: Record<string, unknown>
): Promise<any> {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: toolName, payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(testAgentId, deferredExecutionId);
    }
    throw new Error(errorText);
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(testAgentId, deferredExecutionId);
    }
    throw new Error(errorText);
  }
  return parsedResult;
}

async function buildKeyframe(testAgentId: string): Promise<{
  generatedPath: string;
  editedPath: string;
  editedImageHashChanged: boolean;
}> {
  const keyframePrompt = process.env.REEL_KEYFRAME_PROMPT || DEFAULT_KEYFRAME_PROMPT;
  const editPrompt = process.env.REEL_EDIT_PROMPT || DEFAULT_EDIT_PROMPT;
  const chatgptTabId = process.env.CHATGPT_TAB_ID?.trim();
  const chatgptLogin = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
    action: 'login_with_google',
    waitMs: 0,
    ...(chatgptTabId ? { tabId: chatgptTabId } : {}),
  });
  const activeChatgptTabId =
    (typeof chatgptLogin?.tabId === 'string' && chatgptLogin.tabId.trim()) || chatgptTabId;
  console.log(typeof chatgptLogin?.tabId === 'string' ? '✅ chatgpt login' : '❌ chatgpt login');

  const generated = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
    action: 'send_message',
    prompt: keyframePrompt,
    resultWaitMs: IMAGE_WAIT_MS,
    waitMs: 0,
    ...(activeChatgptTabId ? { tabId: activeChatgptTabId } : {}),
  });

  const generatedPath = extractDownloadedImagePath(generated) || '';
  if (!generatedPath || !(await waitForFile(generatedPath, 120_000))) {
    throw new Error('ChatGPT send_message did not produce a downloaded image attachment');
  }
  bestEffortOpen(generatedPath);
  console.log('✅ chatgpt keyframe generated ->', generatedPath);

  const edited = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
    action: 'send_message',
    fileAssetPaths: [generatedPath],
    prompt: editPrompt,
    resultWaitMs: IMAGE_WAIT_MS,
    waitMs: 0,
    ...(typeof generated?.tabId === 'string'
      ? { tabId: generated.tabId }
      : activeChatgptTabId
        ? { tabId: activeChatgptTabId }
        : {}),
  });

  const editedPath = extractDownloadedImagePath(edited) || '';
  if (!editedPath || !(await waitForFile(editedPath, 120_000))) {
    throw new Error('ChatGPT edit send_message did not produce a downloaded image attachment');
  }

  const generatedHash = sha256File(generatedPath);
  const editedHash = sha256File(editedPath);
  const editedImageHashChanged = generatedHash !== editedHash;
  if (!editedImageHashChanged) {
    throw new Error('ChatGPT edited output is byte-identical to generated keyframe');
  }

  bestEffortOpen(editedPath);
  console.log('✅ chatgpt keyframe edited ->', editedPath);

  return {
    generatedPath,
    editedPath,
    editedImageHashChanged,
  };
}

async function generateGrokVideo(testAgentId: string, startImagePath: string): Promise<string> {
  const grokTabId = process.env.GROK_TAB_ID?.trim();
  const videoPrompt = process.env.REEL_VIDEO_PROMPT || DEFAULT_VIDEO_PROMPT;
  const grokLogin = await invokeCustomTool(testAgentId, 'custom_web_grok', {
    action: 'login_with_google',
    waitMs: 0,
    ...(grokTabId ? { tabId: grokTabId } : {}),
  });
  const activeGrokTabId =
    (typeof grokLogin?.tabId === 'string' && grokLogin.tabId.trim()) || grokTabId;
  console.log(typeof grokLogin?.tabId === 'string' ? '✅ grok login' : '❌ grok login');

  const video = await invokeCustomTool(testAgentId, 'custom_web_grok', {
    action: 'imagine',
    imagineType: 'video',
    prompt: videoPrompt,
    fileAssetPaths: [startImagePath],
    generationTimeoutMs: VIDEO_WAIT_MS,
    downloadResult: true,
    downloadResultTimeoutMs: VIDEO_WAIT_MS,
    autoPlayResult: true,
    waitMs: 800,
    ...(activeGrokTabId ? { tabId: activeGrokTabId } : {}),
  });

  const maybeError = typeof video?.error === 'string' ? video.error : null;
  if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
    throw new Error('Grok is not logged in / blocked (not_logged_in_or_blocked)');
  }

  const videoPath = extractDownloadedVideoPath(video) || '';
  if (!videoPath) {
    const resultUrl = extractVideoResultUrl(video);
    if (resultUrl) {
      throw new Error(
        `Grok returned URL without local download. Configure browser download permissions and retry. URL: ${resultUrl}`
      );
    }
    throw new Error('Grok video did not include downloadedResult.filePath');
  }

  if (!(await waitForFile(videoPath, 120_000))) {
    throw new Error(`Downloaded Grok video missing on disk: ${videoPath}`);
  }

  const stat = fs.statSync(videoPath);
  if (!stat.isFile() || stat.size < MIN_EXPECTED_VIDEO_BYTES) {
    throw new Error(`Downloaded Grok video too small (${stat.size} bytes): ${videoPath}`);
  }

  bestEffortOpen(videoPath);
  console.log('✅ grok raw video ->', videoPath);
  return videoPath;
}

async function main() {
  console.log('🧪 chatgpt_to_grok_aglit_reel E2E');
  console.log('='.repeat(40));
  console.log('Creative plan:', JSON.stringify(CREATIVE_PLAN, null, 2));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  let createdAgentId: string | null = null;

  try {
    const agent = await harness.createTestAgent({
      name: 'chatgpt_to_grok_aglit_reel_e2e',
      toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
      hidden: true,
    });
    const testAgentId = agent.id;
    createdAgentId = agent.id;

    let generatedPath = '';
    let editedPath = '';
    let editedImageHashChanged = false;

    const providedStartImage = process.env.REEL_START_IMAGE_PATH?.trim();
    if (providedStartImage) {
      const resolved = path.resolve(providedStartImage);
      if (!fs.existsSync(resolved)) {
        throw new Error(`REEL_START_IMAGE_PATH not found: ${resolved}`);
      }
      editedPath = resolved;
      generatedPath = resolved;
      editedImageHashChanged = false;
      console.log('⚠️ using provided start image (skipping ChatGPT keyframe build):', resolved);
    } else {
      try {
        const keyframe = await buildKeyframe(testAgentId);
        generatedPath = keyframe.generatedPath;
        editedPath = keyframe.editedPath;
        editedImageHashChanged = keyframe.editedImageHashChanged;
      } catch (error) {
        const fallback = findFallbackStartImage();
        if (!fallback) {
          throw error;
        }
        generatedPath = fallback;
        editedPath = fallback;
        editedImageHashChanged = false;
        console.log(
          '⚠️ keyframe build failed; falling back to branding image:',
          fallback,
          '| reason:',
          error instanceof Error ? error.message : String(error)
        );
      }
    }

    const rawVideoPath = await generateGrokVideo(testAgentId, editedPath);
    const rawFirstFramePath = extractFirstFrame(rawVideoPath, `${SESSION_ID}-raw`);

    const finalVideoPath = renderFinalReel(rawVideoPath);
    if (!(await waitForFile(finalVideoPath, 30_000))) {
      throw new Error(`Final edited reel missing on disk: ${finalVideoPath}`);
    }
    const finalFirstFramePath = extractFirstFrame(finalVideoPath, `${SESSION_ID}-final`);

    const probe = probeVideo(finalVideoPath);
    const frameDiagnostics = analyzeFrameDynamics(
      finalVideoPath,
      `${SESSION_ID}-final`,
      probe.durationSec
    );
    const quality = scoreQuality({
      editedImageHashChanged,
      probe,
      frameDiagnostics,
    });

    bestEffortOpen(finalVideoPath);

    const summary = {
      success: quality.score >= REEL_TARGET_QUALITY_SCORE,
      sessionId: SESSION_ID,
      agentId: testAgentId,
      qualityTarget: REEL_TARGET_QUALITY_SCORE,
      qualityScore: quality.score,
      qualityChecks: quality.checks,
      paths: {
        generatedImagePath: generatedPath,
        editedImagePath: editedPath,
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
      prompts: {
        keyframePrompt: process.env.REEL_KEYFRAME_PROMPT || DEFAULT_KEYFRAME_PROMPT,
        editPrompt: process.env.REEL_EDIT_PROMPT || DEFAULT_EDIT_PROMPT,
        videoPrompt: process.env.REEL_VIDEO_PROMPT || DEFAULT_VIDEO_PROMPT,
      },
      plan: CREATIVE_PLAN,
    };

    console.log(JSON.stringify(summary, null, 2));

    if (!frameDiagnostics.meetsMinimum) {
      throw new Error(
        `Frame dynamics gate failed: uniqueFrames=${frameDiagnostics.uniqueFrameHashes}/${frameDiagnostics.sampleFrames.length}, sceneChanges=${frameDiagnostics.sceneChanges}, required unique>=${frameDiagnostics.minUniqueFrameHashes}, sceneChanges>=${frameDiagnostics.minSceneChanges}`
      );
    }

    if (quality.score < REEL_TARGET_QUALITY_SCORE) {
      throw new Error(
        `Quality gate failed: score ${quality.score}/10 below target ${REEL_TARGET_QUALITY_SCORE}/10`
      );
    }

    if (KEEP_AGENT) {
      spawnSync(
        'node',
        [
          'packages/desktop-app/scripts/open-chat-session.js',
          '--agentId',
          testAgentId,
          '--sessionId',
          SESSION_ID,
          '--mode',
          'voice',
        ],
        { stdio: 'inherit' }
      );
    }

    console.log('='.repeat(40));
    console.log('✅ PASS');
  } finally {
    if (createdAgentId && !KEEP_AGENT) {
      await harness.cleanup();
    }
  }
}

main().catch(async error => {
  console.error('❌ FAIL:', error instanceof Error ? error.message : String(error));
  if (!KEEP_AGENT) {
    await harness.cleanup();
  }
  process.exit(1);
});
