import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestHarness } from '@aglit-ai/testing';
import {
  assertStandardIds,
  cleanupHarnessWithTimeout,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_suno';
const SESSION_ID = `suno-lyrics-midi-e2e-${Date.now().toString(36)}`;

const createMidiLikeWav = (): string => {
  const filePath = path.join(os.tmpdir(), `aglit-suno-midi-like-${Date.now()}.wav`);
  const sampleRate = 22050;
  const noteSeconds = 0.28;
  const notesHz = [261.63, 329.63, 392.0, 523.25, 392.0, 329.63, 261.63, 196.0];
  const samplesPerNote = Math.floor(sampleRate * noteSeconds);
  const totalSamples = samplesPerNote * notesHz.length;
  const pcm = Buffer.alloc(totalSamples * 2);

  for (let n = 0; n < notesHz.length; n += 1) {
    const freq = notesHz[n];
    for (let i = 0; i < samplesPerNote; i += 1) {
      const globalIndex = n * samplesPerNote + i;
      const t = i / sampleRate;
      const envelope = Math.max(0, 1 - i / samplesPerNote);
      const sample = Math.round(
        (Math.sin(2 * Math.PI * freq * t) * 0.78 + Math.sin(2 * Math.PI * (freq * 2) * t) * 0.22) *
          envelope *
          12000
      );
      pcm.writeInt16LE(sample, globalIndex * 2);
    }
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
  return filePath;
};

const assertChromeTabViaJxa = (tabId: string): void => {
  if (process.platform !== 'darwin') return;
  const numericTabId = Number(tabId);
  if (!Number.isFinite(numericTabId)) return;
  const script = `
const chrome = Application('Google Chrome');
const out = { found: false, url: '', title: '' };
const windows = chrome.windows();
for (let i = 0; i < windows.length; i += 1) {
  const tabs = windows[i].tabs();
  for (let j = 0; j < tabs.length; j += 1) {
    const tab = tabs[j];
    if (Number(tab.id()) === ${Math.trunc(numericTabId)}) {
      out.found = true;
      out.url = String(tab.url() || '');
      out.title = String(tab.name() || '');
      break;
    }
  }
  if (out.found) break;
}
JSON.stringify(out);
`.trim();
  const stdout = execFileSync('osascript', ['-l', 'JavaScript', '-e', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const parsed = JSON.parse(stdout) as { found?: boolean; url?: string };
  if (!parsed.found) {
    throw new Error(`JXA could not resolve Chrome tabId=${tabId}`);
  }
  if (typeof parsed.url === 'string' && !parsed.url.includes('suno.com')) {
    throw new Error(`Expected Suno tab for tabId=${tabId}, got url=${parsed.url}`);
  }
};

const analyzeAudioFile = (
  audioPath: string
): {
  bytes: number;
  durationSec?: number;
} => {
  const bytes = fs.statSync(audioPath).size;
  let durationSec: number | undefined;
  if (process.platform === 'darwin') {
    try {
      const afinfo = execFileSync('afinfo', [audioPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const match = afinfo.match(/estimated duration:\s+([0-9.]+)\s+sec/i);
      if (match?.[1]) {
        durationSec = Number(match[1]);
      }
    } catch {
      // best-effort metadata extraction
    }
  }
  return { bytes, durationSec };
};

const ensureSunoLogin = async (params: {
  agentId: string;
  sessionId: string;
  tabIds: Set<string>;
}): Promise<any> => {
  let currentTabId: string | undefined;
  let lastLogin: any;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const login = await invokeCustomTool({
      harness,
      agentId: params.agentId,
      sessionId: params.sessionId,
      toolId: TOOL_ID,
      payload: {
        action: 'login_with_google',
        loginTimeoutMs: 120000,
        ...(currentTabId ? { tabId: currentTabId } : {}),
      },
    });
    trackTabId(params.tabIds, login);
    assertStandardIds(login, `login_with_google(attempt_${attempt})`);
    if (typeof login.tabId === 'string' && login.tabId.trim()) {
      currentTabId = login.tabId;
    }
    if (!login.error) return login;
    const errorText = String(login.error || '');
    if (!errorText.includes('not_logged_in')) {
      throw new Error(`login_with_google returned unexpected error: ${JSON.stringify(login)}`);
    }
    lastLogin = login;
    await new Promise<void>(resolve => setTimeout(resolve, 1500));
  }

  throw new Error(
    `login_with_google did not complete after retries. ` +
      `If this account needs credentials, set SUNO_GOOGLE_EMAIL and SUNO_GOOGLE_PASSWORD in env. ` +
      `last=${JSON.stringify(lastLogin)}`
  );
};

async function main(): Promise<void> {
  console.log('🧪 custom_web_suno lyrics+midi E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Suno Lyrics + MIDI E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();
  const audioInputPath = createMidiLikeWav();
  const lyrics = [
    'Neon clocks tick in perfect time,',
    'Pixel rain and a silver chime,',
    'Step by step, we rise and glow,',
    'From midnight streets to morning snow.',
  ].join('\n');
  const style =
    'recognizable MIDI melody, chiptune-pop, clear lead vocal, 118 bpm, bright and punchy mix';
  const title = `Aglit Lyrics Arg Probe ${Date.now().toString(36)}`;

  try {
    const login = await ensureSunoLogin({
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    if (login.tabId) {
      assertChromeTabViaJxa(login.tabId);
    }

    const send = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'send_message',
        prompt:
          'Use the uploaded melody as the core motif. Generate one song with clear sung vocals using the exact provided lyrics.',
        lyrics,
        style,
        title,
        instrumental: false,
        audioInputPath,
        generationTimeoutMs: 420000,
        timeoutMs: 480000,
        ...(login.tabId ? { tabId: login.tabId } : {}),
      },
    });
    trackTabId(tabIds, send);
    assertStandardIds(send, 'send_message');
    if (send.error) {
      throw new Error(`send_message returned error: ${JSON.stringify(send)}`);
    }

    const responseText = String(send.response || '');
    for (const marker of ['Suno args applied', 'lyrics=set']) {
      if (!responseText.includes(marker)) {
        throw new Error(`Expected response marker "${marker}" in: ${responseText}`);
      }
    }
    if (
      !(
        responseText.includes('instrumental=off') ||
        responseText.includes('instrumental=requested_off') ||
        responseText.includes('instrumental=not_found')
      )
    ) {
      throw new Error(`Expected instrumental marker in: ${responseText}`);
    }
    if (!(responseText.includes('style=set') || responseText.includes('style=not_found'))) {
      throw new Error(`Expected style marker in: ${responseText}`);
    }
    if (!(responseText.includes('title=set') || responseText.includes('title=not_found'))) {
      throw new Error(`Expected title marker in: ${responseText}`);
    }
    if (!Array.isArray(send.attachments) || send.attachments.length === 0) {
      throw new Error(`send_message missing downloaded audio: ${JSON.stringify(send)}`);
    }

    for (const attachmentPath of send.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(send.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
      const stats = analyzeAudioFile(attachmentPath);
      if (stats.bytes < 150_000) {
        throw new Error(`downloaded audio too small (${stats.bytes} bytes): ${attachmentPath}`);
      }
      if (typeof stats.durationSec === 'number' && stats.durationSec < 8) {
        throw new Error(`downloaded audio too short (${stats.durationSec}s): ${attachmentPath}`);
      }
    }

    console.log('✅ Suno accepted explicit lyrics/style/title/instrumental + MIDI-like upload');
    console.log(`   source=${audioInputPath}`);
    console.log(`   title=${title}`);
    console.log(`   attachments=${send.attachments.join(', ')}`);
  } finally {
    await closeTrackedTabs({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    await cleanupHarnessWithTimeout({ harness, timeoutMs: 45_000 });
    if (fs.existsSync(audioInputPath)) {
      fs.unlinkSync(audioInputPath);
    }
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await cleanupHarnessWithTimeout({ harness, timeoutMs: 45_000 });
  process.exit(1);
});
