/**
 * E2E test for custom_musescore action tool.
 *
 * Validates that MuseScore can:
 * - generate a simple C major scale (MusicXML)
 * - export PDF
 * - export audio (mp3)
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-musescore.e2e.test.ts
 *
 * Requires:
 * - Desktop API server running (pnpm run dev)
 * - MuseScore installed or installable by the tool
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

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

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseJsonOrThrow(text: string, label: string): any {
  const trimmed = stripExecutionIdSuffix((text || '').trim());
  try {
    return JSON.parse(trimmed);
  } catch {
    // Tool responses may append non-JSON footer text (e.g., "[Tool Execution ID: ...]").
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
    throw new Error(`${label}: expected JSON response but got: ${trimmed.slice(0, 300)}`);
  }
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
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

async function invokeMuseScore(
  payload: Record<string, unknown>,
  options?: { timeout?: number; sessionId?: string }
) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_musescore', payload },
    'root-agent',
    {
      timeout: options?.timeout,
      sessionId: options?.sessionId,
      reason: 'E2E: MuseScore via p1_custom invoke',
    }
  );

  if (!result.success) {
    throw new Error(result.error || result.response || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }

  // p1_custom invoke returns: { action:'invoke', success:true, toolId:'custom_musescore', result: <tool-result> }
  return parsed?.result ?? parsed;
}

function assertFileHeader(filePath: string, kind: 'pdf' | 'musicxml' | 'mp3'): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing expected ${kind} at ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 16) {
    throw new Error(`Invalid ${kind} file at ${filePath} (size=${stat.size})`);
  }

  const head = fs.readFileSync(filePath, { encoding: null }).subarray(0, 16);
  if (kind === 'pdf') {
    const sig = head.subarray(0, 5).toString('ascii');
    if (sig !== '%PDF-') {
      throw new Error(`PDF signature mismatch for ${filePath}: got ${JSON.stringify(sig)}`);
    }
    return;
  }

  if (kind === 'musicxml') {
    const text = head.toString('utf8');
    if (!text.startsWith('<?xml') && !text.trimStart().startsWith('<')) {
      throw new Error(`MusicXML header mismatch for ${filePath}: got ${JSON.stringify(text)}`);
    }
    return;
  }

  // mp3 can start with "ID3" or an MPEG frame sync (0xFF Ex)
  const tag = head.subarray(0, 3).toString('ascii');
  const b0 = head[0];
  if (tag !== 'ID3' && b0 !== 0xff) {
    throw new Error(`MP3 header mismatch for ${filePath}: got ${JSON.stringify(tag)} b0=${b0}`);
  }
}

async function main() {
  console.log('🧪 custom_musescore E2E Test');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sessionId = `e2e-musescore-${Date.now()}`;
  const userData = getDefaultUserDataPath();
  const sessionRoot = path.join(userData, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionRoot, { recursive: true });

  console.log('\n1) Checking install status...\n');
  const checkJson = await invokeMuseScore(
    { action: 'check_install' },
    { timeout: 30000, sessionId }
  );
  const installed = Boolean(checkJson?.installed);
  console.log(`   installed: ${installed ? 'yes' : 'no'}`);
  if (checkJson?.executablePath) {
    console.log(`   executable: ${checkJson.executablePath}`);
  }

  console.log('\n2) Ensuring MuseScore is installed (no-op if already installed)...\n');
  const installJson = await invokeMuseScore(
    { action: 'install_musescore', force: false, installPlugin: false, updateLiveStream: false },
    { timeout: 300000, sessionId }
  );
  if (!installJson?.installed) {
    const steps = Array.isArray(installJson?.nextSteps) ? installJson.nextSteps : [];
    throw new Error(
      `install_musescore did not install MuseScore. ${steps.length ? `nextSteps: ${steps.join(' | ')}` : ''}`
    );
  }

  console.log('\n3) Rendering C major scale (MusicXML + PDF + MP3)...\n');
  const outDir = path.join(sessionRoot, 'musescore');
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`   outputDir: ${outDir}`);

  const renderJson = await invokeMuseScore(
    {
      action: 'render_c_major_scale',
      outputDir: outDir,
      baseName: 'c_major_scale',
      audioFormat: 'mp3',
      bitrateKbps: 192,
      force: true,
      updateLiveStream: false,
    },
    { timeout: 180000, sessionId }
  );

  const scorePath = String(renderJson?.scorePath || '');
  const pdfPath = String(renderJson?.pdfPath || '');
  const audioPath = String(renderJson?.audioPath || '');
  const exported = Boolean(renderJson?.exported);

  if (!exported) {
    throw new Error(
      `render_c_major_scale did not report exported=true. Response: ${render.response}`
    );
  }
  if (!scorePath || !pdfPath || !audioPath) {
    throw new Error(
      `render_c_major_scale missing output paths. scorePath=${scorePath} pdfPath=${pdfPath} audioPath=${audioPath}`
    );
  }

  assertFileHeader(scorePath, 'musicxml');
  assertFileHeader(pdfPath, 'pdf');
  assertFileHeader(audioPath, 'mp3');

  console.log('\n4) Opening MuseScore with the generated score (should show the scale)...\n');
  await invokeMuseScore(
    { action: 'open_app', filePath: scorePath, waitMs: 2000, updateLiveStream: false },
    { timeout: 30000, sessionId }
  );

  console.log('\n5) Capturing view_app snapshot (best-effort)...\n');
  try {
    const viewJson = await invokeMuseScore(
      { action: 'view_app', updateLiveStream: false },
      { timeout: 30000, sessionId }
    );
    const indexUri = viewJson?.view?.indexUri;
    const windowId = viewJson?.view?.windowId;
    console.log(`   view captured: ${indexUri ? 'yes' : 'no'}`);
    if (windowId) console.log(`   windowId: ${windowId}`);
    if (indexUri) console.log(`   indexUri: ${indexUri}`);
  } catch (error: any) {
    console.log(`   view_app failed (non-fatal): ${error?.message || String(error)}`);
  }

  console.log('\n✅ Success: generated MusicXML + PDF + MP3');
  console.log(`   MusicXML: ${scorePath}`);
  console.log(`   PDF:      ${pdfPath}`);
  console.log(`   Audio:    ${audioPath}`);

  const scheme =
    process.env.AGLIT_APP_SCHEME ||
    (process.env.NODE_ENV === 'production' ? 'aglit-ai' : 'aglit-ai-dev');
  const deeplink = `${scheme}://chats/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(
    agentId
  )}&mode=text`;
  console.log(`   Deep link: ${deeplink}`);
  openDeepLink(deeplink);

  process.exit(0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('custom_musescore E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
