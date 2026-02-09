/**
 * Manual E2E test:
 * - Use an existing "humming" recording from a prior session (typically a .mov screen recording with mic audio)
 * - Convert to WAV and clip to a short segment
 * - Transcribe to MIDI via p1_music action=transcribe (Basic Pitch)
 * - Render sheet music PDF via MuseScore (custom_musescore)
 * - Open MuseScore with the resulting score so you can verify it visually
 * - Publish a Music live stream preview (PDF + humming audio + MIDI) and open the session deep link
 *
 * Run with:
 *   AGLIT_SDK_IPC_CONFIG_PATH="$HOME/Library/Application Support/Aglit AI (Dev)/ipc/sdk-ipc.json" \
 *   AGLIT_SDK_BYPASS_XPC=1 AGLIT_SDK_ALLOW_SOCKET_FALLBACK=1 \
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/humming-to-sheetmusic.e2e.test.ts
 *
 * Optional env:
 * - HUM_SESSION_ID: source session containing the humming capture (defaults to the user's referenced session)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseJsonOrThrow(text: string, label: string): any {
  const trimmed = stripExecutionIdSuffix(String(text || '')).trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const candidate = trimmed.slice(start, end + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        // fallthrough
      }
    }
    throw new Error(`${label}: expected JSON response, got: ${trimmed.slice(0, 400)}`);
  }
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  const textToParse =
    rawContent?.type === 'text' && typeof rawContent.text === 'string'
      ? rawContent.text
      : result.response;
  return parseJsonOrThrow(textToParse, 'tool_result');
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const trimmed = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function getDefaultUserDataPath(): string {
  if (process.env.AGLIT_USER_DATA_PATH && process.env.AGLIT_USER_DATA_PATH.trim()) {
    return process.env.AGLIT_USER_DATA_PATH.trim();
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  }
  return path.join(os.homedir(), '.config', 'aglit-ai-dev');
}

function openDeepLink(url: string): void {
  try {
    if (process.platform === 'darwin') {
      spawnSync('open', [url], { stdio: 'ignore' });
      return;
    }
    if (process.platform === 'win32') {
      spawnSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
      return;
    }
    spawnSync('xdg-open', [url], { stdio: 'ignore' });
  } catch {
    // best-effort
  }
}

function findLatestFile(dir: string, suffix: string): string | null {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let best: { path: string; mtimeMs: number } | null = null;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith(suffix.toLowerCase())) continue;
      const p = path.join(dir, entry.name);
      const st = fs.statSync(p);
      if (!best || st.mtimeMs > best.mtimeMs) {
        best = { path: p, mtimeMs: st.mtimeMs };
      }
    }
    return best?.path ?? null;
  } catch {
    return null;
  }
}

function convertMovToWav(sourceMov: string, wavOut: string): void {
  fs.mkdirSync(path.dirname(wavOut), { recursive: true });
  const args = [
    '-y',
    '-i',
    sourceMov,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '22050',
    '-c:a',
    'pcm_s16le',
    wavOut,
  ];
  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(
      `ffmpeg convert failed (exit ${res.status}).\n` +
        `stdout: ${(res.stdout || '').slice(0, 500)}\n` +
        `stderr: ${(res.stderr || '').slice(0, 500)}`
    );
  }
  if (!fs.existsSync(wavOut) || fs.statSync(wavOut).size < 1024) {
    throw new Error(`WAV output missing/too small: ${wavOut}`);
  }
}

function clipAudioForTranscription(sourcePath: string, wavOut: string, seconds: number): void {
  fs.mkdirSync(path.dirname(wavOut), { recursive: true });
  const duration = Math.max(1, Math.min(30, Math.floor(seconds)));
  const args = [
    '-y',
    '-i',
    sourcePath,
    '-t',
    String(duration),
    '-vn',
    '-ac',
    '1',
    '-ar',
    '22050',
    '-c:a',
    'pcm_s16le',
    wavOut,
  ];
  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(
      `ffmpeg clip failed (exit ${res.status}).\n` +
        `stdout: ${(res.stdout || '').slice(0, 500)}\n` +
        `stderr: ${(res.stderr || '').slice(0, 500)}`
    );
  }
  if (!fs.existsSync(wavOut) || fs.statSync(wavOut).size < 1024) {
    throw new Error(`Clipped WAV output missing/too small: ${wavOut}`);
  }
}

async function invokeCustomTool(
  sessionId: string,
  toolName: string,
  payload: Record<string, unknown>,
  opts?: { timeoutMs?: number; reason?: string }
): Promise<any> {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: toolName, payload },
    'root-agent',
    { sessionId, timeout: opts?.timeoutMs, reason: opts?.reason || `E2E: ${toolName}` }
  );
  if (!result.success) {
    throw new Error(result.error || result.response || `p1_custom invoke ${toolName} failed`);
  }
  const parsed = normalizeParsedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    throw new Error(String(parsed?.error || 'Unknown tool error'));
  }
  return parsed?.result ?? parsed;
}

async function main() {
  console.log('🧪 Hum -> MIDI -> MuseScore -> Music Stream E2E');
  console.log('='.repeat(70));

  const available = await harness.ensureServerAvailable({ timeoutMs: 15_000, attempts: 2 });
  if (!available) {
    console.error('❌ Server not available. Start the desktop app (pnpm run dev).');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sourceSessionId =
    (process.env.HUM_SESSION_ID && process.env.HUM_SESSION_ID.trim()) ||
    'e75aae22-c28a-42f8-8208-3bc9878f1bb7';

  const userData = getDefaultUserDataPath();
  const sourceDesktopDir = path.join(
    userData,
    'agents',
    agentId,
    'sessions',
    sourceSessionId,
    'desktop'
  );
  if (!fs.existsSync(sourceDesktopDir)) {
    throw new Error(`Source desktop dir not found: ${sourceDesktopDir}`);
  }

  const sourceMov =
    findLatestFile(sourceDesktopDir, '.mov') ||
    path.join(sourceDesktopDir, 'recording-2026-02-09T07-17-13-257Z.mov');
  if (!sourceMov || !fs.existsSync(sourceMov)) {
    throw new Error(`No .mov recording found under: ${sourceDesktopDir}`);
  }

  const sessionId = `e2e-hum-to-sheetmusic-${Date.now()}`;
  const sessionRoot = path.join(userData, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });

  const wavPath = path.join(sessionRoot, 'humming.wav');
  const clippedAudioPath = path.join(sessionRoot, 'humming.clip.12s.wav');
  const midiOutPath = path.join(sessionRoot, 'humming.basic-pitch.mid');
  const pdfOutPath = path.join(sessionRoot, 'humming.sheetmusic.pdf');

  console.log('\n1) Converting humming .mov -> wav...\n');
  convertMovToWav(sourceMov, wavPath);
  console.log('WAV:', wavPath);

  console.log('\n2) Clipping audio for transcription...\n');
  clipAudioForTranscription(wavPath, clippedAudioPath, 12);
  console.log('Clipped WAV:', clippedAudioPath);

  console.log('\n3) Transcribing clipped audio -> MIDI (p1_music transcribe)...\n');
  const transcribe = await harness.executeTool(
    'p1_music',
    {
      action: 'transcribe',
      audio_path: clippedAudioPath,
      output_path: midiOutPath,
      force: true,
      minimum_note_length_ms: 120,
      onset_threshold: 0.6,
      frame_threshold: 0.35,
      max_notes: 8000,
      max_passes: 6,
    },
    agentId,
    { sessionId, timeout: 10 * 60 * 1000, reason: 'E2E: transcribe humming audio -> MIDI' }
  );
  if (!transcribe.success) {
    throw new Error(transcribe.error || transcribe.response || 'p1_music transcribe failed');
  }
  const transcribeJson = parseJsonOrThrow(transcribe.response, 'p1_music transcribe');
  const midiPath = String(transcribeJson?.output_path || midiOutPath);
  if (!fs.existsSync(midiPath)) {
    throw new Error(`MIDI output missing at ${midiPath}`);
  }
  console.log('MIDI:', midiPath);
  console.log('Transcribe details:', transcribeJson?.details || {});

  console.log('\n4) Exporting sheet music PDF via MuseScore (from MIDI)...\n');
  const exportPdf = await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'export_pdf', inputPath: midiPath, outputPath: pdfOutPath, force: true },
    { timeoutMs: 3 * 60 * 1000, reason: 'E2E: MuseScore export_pdf (from humming MIDI)' }
  );
  const pdfPath = String(exportPdf?.pdfPath || pdfOutPath);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`PDF output missing at ${pdfPath}`);
  }
  console.log('PDF:', pdfPath);

  console.log('\n5) Opening MuseScore with the transcribed MIDI...\n');
  await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'open_app', filePath: midiPath, waitMs: 1500, updateLiveStream: false },
    { timeoutMs: 30_000, reason: 'E2E: MuseScore open_app (MIDI)' }
  );

  console.log('\n6) Publishing Music live stream preview (PDF + humming audio + MIDI)...\n');
  const songId = `hum-${Date.now()}`;
  const publish = await harness.executeTool(
    'p1_music',
    {
      action: 'publish_preview',
      song_id: songId,
      title: 'Humming -> Sheet Music (Basic Pitch)',
      pdf_path: pdfPath,
      audio_path: clippedAudioPath,
      midi_path: midiPath,
      status: 'ended',
    },
    agentId,
    { sessionId, timeout: 30_000, reason: 'E2E: publish Music stream preview' }
  );
  if (!publish.success) {
    throw new Error(publish.error || publish.response || 'p1_music publish_preview failed');
  }

  const scheme =
    process.env.AGLIT_APP_SCHEME ||
    (process.env.NODE_ENV === 'production' ? 'aglit-ai' : 'aglit-ai-dev');
  const deeplink = `${scheme}://chats/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(
    agentId
  )}&mode=text`;

  console.log('\n✅ Success');
  console.log('Session:', sessionId);
  console.log('Deep link:', deeplink);
  console.log('Humming audio:', clippedAudioPath);
  console.log('MIDI:', midiPath);
  console.log('PDF:', pdfPath);

  openDeepLink(deeplink);
}

main()
  .catch(err => {
    console.error('❌ E2E failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await harness.cleanup();
  });
