/**
 * Manual chat-driven E2E test:
 * "Create a 10 second EDM song and then create sheet music for it"
 *
 * Expected high-level tool flow:
 * - custom_web_suno: generate_song + download_audio (yields downloadedFilePath)
 * - p1_music: transcribe (audio -> MIDI)
 * - custom_musescore: open_app (open MIDI in MuseScore)
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/edm-song-to-sheetmusic.chat.e2e.test.ts
 *
 * Notes:
 * - This test requires the desktop API server running (pnpm run dev).
 * - It also requires Suno to be logged-in in the controlled browser profile.
 * - It is skipped under Jest by default.
 */

import fs from 'node:fs';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

type ToolExecution = {
  toolName: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
};

type StreamEvent = {
  type: string;
  data?: Record<string, unknown>;
  delta?: string;
  error?: string;
  reason?: string;
};

async function startChatAndWait(
  agentId: string,
  sessionId: string,
  query: string,
  baseUrl: string,
  timeoutMs: number
): Promise<{ toolExecutions: ToolExecution[]; assistantText: string }> {
  const url = `${baseUrl}/chats/${agentId}/stream`;

  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ query, sessionId, autoApproveTools: true }),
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
      const jsonStr = line.slice(6).trim();
      if (!jsonStr || jsonStr === '[DONE]') continue;
      try {
        events.push(JSON.parse(jsonStr) as StreamEvent);
      } catch {
        // ignore
      }
    }

    const toolExecutions: ToolExecution[] = [];
    const toolStartById: Record<string, StreamEvent> = {};
    let assistantText = '';

    for (const ev of events) {
      if (ev.type === 'tool_start') {
        const data = ev.data || {};
        const toolName = String(data.toolName || '');
        const id = String((data as any).id || toolName);
        toolStartById[id] = ev;
      }

      if (ev.type === 'tool_complete') {
        const data = ev.data || {};
        const toolName = String(data.toolName || '');
        const id = String((data as any).id || toolName);
        const start = toolStartById[id];
        const args =
          (start?.data?.arguments as Record<string, unknown> | undefined) ||
          (data.arguments as Record<string, unknown> | undefined) ||
          {};
        const result = (data.result as Record<string, unknown> | undefined) || {};
        toolExecutions.push({ toolName, arguments: args, result });
      }

      if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
        assistantText += ev.delta;
      }

      if (ev.type === 'error' && ev.error) {
        throw new Error(String(ev.error));
      }
    }

    return { toolExecutions, assistantText };
  } finally {
    clearTimeout(timeoutId);
  }
}

function extractCustomToolResult(exec: ToolExecution): any | null {
  // p1_custom invoke returns tool output nested under result/content (best-effort).
  const result = exec.result || {};
  const meta = (result as any)?._meta?.result;
  if (meta) return meta;
  const content = (result as any)?.content;
  if (Array.isArray(content)) {
    const text = content
      .filter((c: any) => c?.type === 'text' && typeof c?.text === 'string')
      .map((c: any) => c.text)
      .join('\n')
      .trim();
    if (text.startsWith('{') && text.endsWith('}')) {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function main() {
  console.log('🧪 Root Agent Chat E2E: EDM -> Sheet Music');
  console.log('='.repeat(70));

  const available = await harness.ensureServerAvailable({ timeoutMs: 15_000, attempts: 2 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sessionId = `e2e-edm-sheetmusic-${Date.now()}`;

  const query =
    'Create a 10 second instrumental EDM song.\n' +
    'Use Suno to generate the song, then download the audio file.\n' +
    'Call Suno via p1_custom action=invoke with x_aglit_tool_name=custom_web_suno.\n' +
    'Then transcribe the downloaded audio into a MIDI using p1_music action=transcribe.\n' +
    'Then open the MIDI in MuseScore via p1_custom action=invoke with x_aglit_tool_name=custom_musescore and payload action=open_app (with filePath).\n' +
    'Return the final local paths for: audio file, midi file, and the MuseScore file you opened.';

  const { toolExecutions, assistantText } = await startChatAndWait(
    agentId,
    sessionId,
    query,
    harness.baseUrl,
    12 * 60 * 1000
  );

  const sunoInvokes = toolExecutions.filter(exec => exec.toolName === 'custom_web_suno');
  const sunoViaP1Custom = toolExecutions.filter(
    exec =>
      exec.toolName === 'p1_custom' &&
      exec.arguments?.action === 'invoke' &&
      exec.arguments?.x_aglit_tool_name === 'custom_web_suno'
  );

  const musicTranscribes = toolExecutions.filter(
    exec => exec.toolName === 'p1_music' && exec.arguments?.action === 'transcribe'
  );

  const musescoreOpens = toolExecutions.filter(
    exec => exec.toolName === 'custom_musescore' && exec.arguments?.action === 'open_app'
  );
  const musescoreViaP1Custom = toolExecutions.filter(
    exec =>
      exec.toolName === 'p1_custom' &&
      exec.arguments?.action === 'invoke' &&
      exec.arguments?.x_aglit_tool_name === 'custom_musescore'
  );

  const allSuno = [...sunoInvokes, ...sunoViaP1Custom];
  const allMuseOpen = [...musescoreOpens, ...musescoreViaP1Custom];

  console.log(`Tool executions: ${toolExecutions.length}`);
  console.log(`Suno calls: ${allSuno.length}`);
  console.log(`p1_music transcribe calls: ${musicTranscribes.length}`);
  console.log(`MuseScore open calls: ${allMuseOpen.length}`);

  // Best-effort extraction of paths from tool results.
  let audioPath: string | undefined;
  for (const exec of allSuno) {
    const action = String(exec.arguments?.action || '');
    if (action !== 'download_audio') continue;
    const toolOut = exec.toolName === 'p1_custom' ? extractCustomToolResult(exec) : exec.result;
    const candidate = toolOut?.downloadedFilePath;
    if (typeof candidate === 'string' && candidate.trim()) {
      audioPath = candidate.trim();
      break;
    }
  }

  let midiPath: string | undefined;
  if (musicTranscribes.length > 0) {
    const toolOut = musicTranscribes[musicTranscribes.length - 1]?.result as any;
    const candidate = toolOut?.output_path || toolOut?._meta?.result?.output_path;
    if (typeof candidate === 'string' && candidate.trim()) {
      midiPath = candidate.trim();
    }
  }

  console.log('Audio path (downloaded):', audioPath || '(not found)');
  console.log('MIDI path (transcribed):', midiPath || '(not found)');

  if (audioPath && !fs.existsSync(audioPath)) {
    throw new Error(`Downloaded audio file missing at ${audioPath}`);
  }
  if (midiPath && !fs.existsSync(midiPath)) {
    throw new Error(`Transcribed MIDI file missing at ${midiPath}`);
  }

  // Surface assistant output for debugging.
  console.log('\nAssistant (first 400 chars):');
  console.log((assistantText || '').slice(0, 400));

  const ok =
    (audioPath ? true : false) &&
    (midiPath ? true : false) &&
    allMuseOpen.length > 0 &&
    musicTranscribes.length > 0;

  if (!ok) {
    throw new Error(
      'Did not observe the expected tool chain. ' +
        'Ensure Suno is logged in and that tools are enabled for root-agent.'
    );
  }

  console.log('\n✅ Chat E2E observed expected chain (best-effort).');
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;
if (IS_JEST) {
  describe('EDM -> sheet music chat E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
