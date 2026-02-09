/**
 * Manual E2E test:
 * - Generate a C major scale score (MusicXML)
 * - Export to PDF + audio via MuseScore CLI
 * - Open MuseScore with the score (visible app window)
 * - Publish a Music live stream preview (PDF + audio)
 *
 * Run with:
 *   AGLIT_SDK_IPC_CONFIG_PATH="$HOME/Library/Application Support/Aglit AI (Dev)/ipc/sdk-ipc.json" \
 *   AGLIT_SDK_BYPASS_XPC=1 AGLIT_SDK_ALLOW_SOCKET_FALLBACK=1 \
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/musescore-c-major-scale.e2e.test.ts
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
  console.log('🧪 MuseScore C Major Scale E2E');
  console.log('='.repeat(70));

  const available = await harness.ensureServerAvailable({ timeoutMs: 15_000, attempts: 2 });
  if (!available) {
    console.error('❌ Server not available. Start the desktop app (pnpm run dev).');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sessionId = `e2e-musescore-c-major-scale-${Date.now()}`;
  const userData = getDefaultUserDataPath();
  const sessionRoot = path.join(userData, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });

  const scorePath = path.join(sessionRoot, 'c-major-scale.musicxml');
  const pdfPath = path.join(sessionRoot, 'c-major-scale.pdf');
  const audioPath = path.join(sessionRoot, 'c-major-scale.mp3');

  console.log('\n1) Generating C major scale MusicXML...\n');
  const create = await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'create_c_major_scale', scorePath, force: true, updateLiveStream: false },
    { timeoutMs: 30_000, reason: 'E2E: MuseScore create_c_major_scale' }
  );
  if (!fs.existsSync(scorePath)) {
    throw new Error(`Score not created at ${scorePath} (tool output: ${JSON.stringify(create)})`);
  }
  console.log('Score:', scorePath);

  console.log('\n2) Exporting PDF...\n');
  await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'export_pdf', inputPath: scorePath, outputPath: pdfPath, force: true },
    { timeoutMs: 2 * 60 * 1000, reason: 'E2E: MuseScore export_pdf (C major)' }
  );
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`PDF output missing at ${pdfPath}`);
  }
  console.log('PDF:', pdfPath);

  console.log('\n3) Exporting audio...\n');
  await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'export_audio', inputPath: scorePath, outputPath: audioPath, force: true },
    { timeoutMs: 2 * 60 * 1000, reason: 'E2E: MuseScore export_audio (C major)' }
  );
  if (!fs.existsSync(audioPath)) {
    throw new Error(`Audio output missing at ${audioPath}`);
  }
  console.log('Audio:', audioPath);

  console.log('\n4) Opening MuseScore with the score...\n');
  await invokeCustomTool(
    sessionId,
    'custom_musescore',
    { action: 'open_app', filePath: scorePath, waitMs: 1500, updateLiveStream: false },
    { timeoutMs: 30_000, reason: 'E2E: MuseScore open_app (C major)' }
  );

  console.log('\n5) Publishing Music live stream preview (PDF + audio)...\n');
  const songId = `c-major-${Date.now()}`;
  const publish = await harness.executeTool(
    'p1_music',
    {
      action: 'publish_preview',
      song_id: songId,
      title: 'C Major Scale (MuseScore)',
      pdf_path: pdfPath,
      audio_path: audioPath,
      status: 'ended',
    },
    agentId,
    { sessionId, timeout: 30_000, reason: 'E2E: publish Music stream preview (C major)' }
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
