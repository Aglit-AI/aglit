/**
 * Manual E2E test for p1_music action=transcribe (Basic Pitch).
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/music-tool.transcribe.e2e.test.ts
 *
 * Requires:
 * - Desktop API server running (pnpm run dev)
 *
 * Notes:
 * - First run will `npm install` a small isolated runtime under user data:
 *   ~/Library/Application Support/Aglit AI (Dev)/audio-models/__basic_pitch_ts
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

function writeWav16PcmMono(params: {
  outPath: string;
  sampleRate: number;
  segments: Array<{ hz: number; seconds: number; gain?: number }>;
}): void {
  const { outPath, sampleRate, segments } = params;
  const samples: number[] = [];
  for (const seg of segments) {
    const len = Math.max(0, Math.floor(seg.seconds * sampleRate));
    const gain = typeof seg.gain === 'number' ? seg.gain : 0.25;
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate;
      const s = Math.sin(2 * Math.PI * seg.hz * t) * gain;
      // Fade in/out slightly to reduce clicks.
      const fadeLen = Math.min(Math.floor(0.01 * sampleRate), Math.floor(len / 2));
      let env = 1.0;
      if (fadeLen > 0) {
        if (i < fadeLen) env = i / fadeLen;
        else if (i > len - fadeLen) env = (len - i) / fadeLen;
      }
      samples.push(s * env);
    }
  }

  const numSamples = samples.length;
  const bytesPerSample = 2;
  const dataSize = numSamples * bytesPerSample;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 4, 'ascii');
  header.write('fmt ', 12, 4, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // channels
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * bytesPerSample, 28); // byte rate
  header.writeUInt16LE(bytesPerSample, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 4, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  const data = Buffer.alloc(dataSize);
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const v = Math.round(s * 32767);
    data.writeInt16LE(v, i * 2);
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([header, data]));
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
      // start "" "<url>"
      spawnSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
      return;
    }
    spawnSync('xdg-open', [url], { stdio: 'ignore' });
  } catch {
    // best-effort
  }
}

async function main() {
  console.log('🧪 p1_music transcribe E2E (Basic Pitch)');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sessionId = `e2e-music-transcribe-${Date.now()}`;
  const userData = getDefaultUserDataPath();
  const sessionRoot = path.join(userData, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });

  // Put outputs under the session folder so the desktop UI can load them via /session-assets.
  const midiOutPath = path.join(sessionRoot, 'transcribed.basic-pitch.mid');
  const pdfOutPath = path.join(sessionRoot, 'transcribed.score.pdf');
  const mp3OutPath = path.join(sessionRoot, 'transcribed.audio.mp3');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-basic-pitch-e2e-'));
  const wavPath = path.join(tmpDir, 'c_major_sine.wav');

  // C major-ish: C4 D4 E4 F4 G4 A4 B4 C5
  const freqs = [261.63, 293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25];
  writeWav16PcmMono({
    outPath: wavPath,
    sampleRate: 44100,
    segments: freqs.map(hz => ({ hz, seconds: 0.35 })),
  });

  console.log('Input WAV:', wavPath);
  console.log('Session root:', sessionRoot);

  const result = await harness.executeTool(
    'p1_music',
    { action: 'transcribe', audio_path: wavPath, output_path: midiOutPath, force: true },
    agentId,
    { sessionId, timeout: 10 * 60 * 1000, reason: 'E2E: p1_music transcribe' }
  );

  if (!result.success) {
    throw new Error(result.error || result.response || 'p1_music transcribe failed');
  }

  const json = parseJsonOrThrow(result.response, 'p1_music transcribe');
  const outputPath = String(json?.output_path || '');
  const details = json?.details || {};

  if (!outputPath) {
    throw new Error(`Missing output_path. Response: ${result.response}`);
  }
  if (!fs.existsSync(outputPath)) {
    throw new Error(`MIDI output missing at ${outputPath}`);
  }

  const head = fs.readFileSync(outputPath).subarray(0, 4).toString('ascii');
  if (head !== 'MThd') {
    throw new Error(`MIDI header mismatch for ${outputPath}: got ${JSON.stringify(head)}`);
  }

  // Export PDF + MP3, then open in MuseScore (best-effort) so the session has viewable assets.
  const exportPdf = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_musescore',
      payload: { action: 'export_pdf', inputPath: outputPath, outputPath: pdfOutPath, force: true },
    },
    agentId,
    { sessionId, timeout: 180000, reason: 'E2E: MuseScore export_pdf (from MIDI)' }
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
        inputPath: outputPath,
        outputPath: mp3OutPath,
        audioFormat: 'mp3',
        bitrateKbps: 192,
        force: true,
      },
    },
    agentId,
    { sessionId, timeout: 180000, reason: 'E2E: MuseScore export_audio (from MIDI)' }
  );
  if (!exportAudio.success) {
    throw new Error(
      exportAudio.error || exportAudio.response || 'custom_musescore export_audio failed'
    );
  }

  await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_musescore',
      payload: { action: 'open_app', filePath: outputPath, waitMs: 1500, updateLiveStream: false },
    },
    agentId,
    { sessionId, timeout: 30000, reason: 'E2E: MuseScore open_app (MIDI)' }
  );

  console.log('MIDI output:', outputPath);
  if (typeof details?.noteCount === 'number') {
    console.log('noteCount:', details.noteCount);
  }

  console.log('PDF output:', pdfOutPath);
  console.log('MP3 output:', mp3OutPath);

  // Publish a "Music" live stream preview (PDF + audio playback) so it shows up in the stream panel.
  const songId = `song-${Date.now()}`;
  const publishPreview = await harness.executeTool(
    'p1_music',
    {
      action: 'publish_preview',
      song_id: songId,
      title: 'Transcription Preview',
      pdf_path: pdfOutPath,
      audio_path: mp3OutPath,
      midi_path: outputPath,
      status: 'ended',
    },
    agentId,
    { sessionId, timeout: 30000, reason: 'E2E: p1_music publish_preview (music stream)' }
  );
  if (!publishPreview.success) {
    throw new Error(
      publishPreview.error || publishPreview.response || 'p1_music publish_preview failed'
    );
  }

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
  describe('p1_music transcribe E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
