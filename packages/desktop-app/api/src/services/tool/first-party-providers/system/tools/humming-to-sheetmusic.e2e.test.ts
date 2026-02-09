/**
 * Manual E2E test:
 * - Use an existing "humming" recording from a prior session (typically a .mov screen recording with mic audio)
 * - Transcribe to MIDI via p1_music action=transcribe (Basic Pitch)
 * - Render sheet music + audio via MuseScore (custom_musescore)
 * - Publish a Music live stream preview (PDF + audio player) and open the session deep link
 *
 * Run with:
 *   AGLIT_SDK_IPC_CONFIG_PATH="$HOME/Library/Application Support/Aglit AI (Dev)/ipc/sdk-ipc.json" \
 *   AGLIT_SDK_BYPASS_XPC=1 AGLIT_SDK_ALLOW_SOCKET_FALLBACK=1 \
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/humming-to-sheetmusic.e2e.test.ts
 *
 * Optional env:
 * - HUM_SESSION_ID: source session containing the humming capture (defaults to the one Allen referenced)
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
    throw new Error(`${label}: expected JSON response, got: ${trimmed.slice(0, 300)}`);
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

async function main() {
  console.log('🧪 Hum -> MIDI -> MuseScore -> Music Stream E2E');
  console.log('='.repeat(70));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start the API server first (pnpm run dev).');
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
  const sourceMov = findLatestFile(sourceDesktopDir, '.mov');
  if (!sourceMov) {
    throw new Error(`Could not find a .mov recording under: ${sourceDesktopDir}`);
  }

  const sessionId = `e2e-hum-to-sheetmusic-${Date.now()}`;
  const sessionRoot = path.join(userData, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });

  const midiOutPath = path.join(sessionRoot, 'hum.transcribed.basic-pitch.mid');
  const pdfOutPath = path.join(sessionRoot, 'hum.sheetmusic.pdf');
  const mp3OutPath = path.join(sessionRoot, 'hum.audio.mp3');

  console.log('Source hum recording:', sourceMov);
  console.log('Target session:', sessionId);

  // Transcribe audio track from the .mov directly (ffmpeg-static inside Basic Pitch runtime decodes it).
  const transcribe = await harness.executeTool(
    'p1_music',
    { action: 'transcribe', audio_path: sourceMov, output_path: midiOutPath, force: true },
    agentId,
    { sessionId, timeout: 10 * 60 * 1000, reason: 'E2E: transcribe humming .mov -> MIDI' }
  );
  if (!transcribe.success) {
    throw new Error(transcribe.error || transcribe.response || 'p1_music transcribe failed');
  }
  const transcribeJson = parseJsonOrThrow(transcribe.response, 'p1_music transcribe');
  const midiPath = String(transcribeJson?.output_path || midiOutPath);
  if (!fs.existsSync(midiPath)) {
    throw new Error(`MIDI output missing at ${midiPath}`);
  }

  // Render via MuseScore (CLI export)
  const exportPdf = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_musescore',
      payload: { action: 'export_pdf', inputPath: midiPath, outputPath: pdfOutPath, force: true },
    },
    agentId,
    { sessionId, timeout: 180000, reason: 'E2E: MuseScore export_pdf (from humming MIDI)' }
  );
  if (!exportPdf.success) {
    throw new Error(exportPdf.error || exportPdf.response || 'custom_musescore export_pdf failed');
  }

  const exportAudio = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_musescore',
      payload: {
        action: 'export_audio',
        inputPath: midiPath,
        outputPath: mp3OutPath,
        audioFormat: 'mp3',
        bitrateKbps: 192,
        force: true,
      },
    },
    agentId,
    { sessionId, timeout: 180000, reason: 'E2E: MuseScore export_audio (from humming MIDI)' }
  );
  if (!exportAudio.success) {
    throw new Error(
      exportAudio.error || exportAudio.response || 'custom_musescore export_audio failed'
    );
  }

  // Best-effort: open MuseScore for manual inspection.
  await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_musescore',
      payload: { action: 'open_app', filePath: midiPath, waitMs: 1500, updateLiveStream: false },
    },
    agentId,
    { sessionId, timeout: 30000, reason: 'E2E: MuseScore open_app (MIDI)' }
  );

  // Publish "Music" live stream preview with PDF + MP3 playback.
  const songId = `hum-${Date.now()}`;
  const publish = await harness.executeTool(
    'p1_music',
    {
      action: 'publish_preview',
      song_id: songId,
      title: 'Hummed Tune Transcription',
      pdf_path: pdfOutPath,
      audio_path: mp3OutPath,
      midi_path: midiPath,
      status: 'ended',
    },
    agentId,
    { sessionId, timeout: 30000, reason: 'E2E: publish Music stream preview' }
  );
  if (!publish.success) {
    throw new Error(publish.error || publish.response || 'p1_music publish_preview failed');
  }

  console.log('MIDI output:', midiPath);
  console.log('PDF output:', pdfOutPath);
  console.log('MP3 output:', mp3OutPath);

  const scheme =
    process.env.AGLIT_APP_SCHEME ||
    (process.env.NODE_ENV === 'production' ? 'aglit-ai' : 'aglit-ai-dev');
  const deeplink = `${scheme}://chats/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(
    agentId
  )}&mode=text`;
  console.log('Deep link:', deeplink);
  openDeepLink(deeplink);

  console.log('\n✅ Success');
  process.exit(0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;
if (IS_JEST) {
  describe('Hum -> sheet music E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
