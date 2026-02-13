/**
 * Voice Shortcut E2E (TTS -> STT -> Chat)
 *
 * Uses avatar TTS (Kokoro) to generate audio, transcribes via p1_office (tool=transcribe),
 * then feeds the transcript into a chat stream to verify shortcut execution.
 *
 * Prerequisites:
 *   - Kokoro TTS environment: node scripts/setup-python-deps.js --env kokoro-tts
 *   - Whisper environment: node scripts/setup-python-deps.js --env whisper
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/voice/voice-shortcut-tts-stt.e2e.test.ts
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ChatApiEndpoint, requestChatApi } from '@aglit-ai/types';
import { AVAILABLE_VOICES } from '../tool/first-party-providers/system/tools/kokoro-bridge';
import { TestHarness } from '@aglit-ai/testing';

const ROOT_AGENT_ID = 'root-agent';

const phrases = [
  {
    label: 'spotify play',
    text: 'play black pink on spotify',
    expectedTool: 'custom_spotify',
    requiredTokens: ['spotify', 'black', 'pink'],
  },
  {
    label: 'youtube play',
    text: 'play black pink on youtube',
    expectedTool: 'custom_web_youtube',
    requiredTokens: ['youtube', 'black', 'pink'],
  },
  {
    label: 'yahoo open',
    text: 'go to yahoo.com',
    expectedTool: 'custom_web_yahoo',
    requiredTokens: ['yahoo'],
  },
  {
    label: 'yahoo open alt',
    text: 'open yahoo',
    expectedTool: 'custom_web_yahoo',
    requiredTokens: ['yahoo'],
  },
  {
    label: 'time shortcut',
    text: 'what time is it',
    expectedTool: 'p1_avatar',
    requiredTokens: ['time'],
  },
];

function getUserDataPath(): string {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/') ? path.join(os.homedir(), override.slice(2)) : override;
  }
  return path.join(os.homedir(), '.aglit-ai');
}

function getVenvPythonPath(venvName: string): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(
    getUserDataPath(),
    'python-venvs',
    process.platform,
    venvName,
    binDir,
    pythonBin
  );
}

function isWhisperAvailable(): boolean {
  const pythonPath = getVenvPythonPath('whisper');
  if (!fs.existsSync(pythonPath)) {
    return false;
  }
  const checkResult = spawnSync(pythonPath, ['-c', 'from faster_whisper import WhisperModel'], {
    encoding: 'utf8',
    timeout: 10000,
  });
  return checkResult.status === 0;
}

async function transcribeAudio(harness: TestHarness, audioPath: string): Promise<string> {
  const result = await harness.executeTool(
    'p1_office',
    { tool: 'transcribe', action: 'file', audio_path: audioPath, model: 'small', diarize: false },
    ROOT_AGENT_ID,
    { timeout: 180000 }
  );

  if (!result.success) {
    throw new Error(result.error || 'STT failed');
  }

  const meta = result.rawResult?._meta?.result ?? result.rawResult;
  if (!meta?.text || typeof meta.text !== 'string') {
    throw new Error('STT returned empty transcript');
  }

  return meta.text.trim();
}

async function invokeChatStream(
  harness: TestHarness,
  query: string,
  sessionId: string
): Promise<any[]> {
  const response = await requestChatApi({
    baseUrl: harness.baseUrl,
    endpoint: ChatApiEndpoint.PROVIDER_STREAM,
    params: {},
    query: { agentId: ROOT_AGENT_ID },
    headers: { Accept: 'text/event-stream' },
    body: { query, sessionId },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Chat stream failed: HTTP ${response.status}: ${text}`);
  }

  const text = await response.text();
  const events: any[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    try {
      events.push(JSON.parse(line.slice(6)));
    } catch {
      // ignore non-JSON lines
    }
  }
  return events;
}

async function main() {
  console.log('🧪 Voice Shortcut E2E (TTS -> STT -> Chat)\n');

  const harness = new TestHarness();
  const tempFiles: string[] = [];
  const results: { name: string; passed: boolean; skipped?: boolean; error?: string }[] = [];

  const cleanup = async () => {
    for (const file of tempFiles) {
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
        }
      } catch {
        // ignore cleanup errors
      }
    }
    await harness.cleanup();
  };

  const serverAvailable = await harness.ensureServerAvailable();
  if (!serverAvailable) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await cleanup();
    process.exit(1);
  }

  if (!isWhisperAvailable()) {
    console.log('⚠️ Whisper not available. Run: node scripts/setup-python-deps.js --env whisper');
    console.log('Skipping voice shortcut tests.');
    await cleanup();
    process.exit(0);
  }

  const voiceVariants = (
    process.env.VOICE_SHORTCUT_VOICES?.split(',')
      .map(v => v.trim())
      .filter(Boolean) || [AVAILABLE_VOICES['en-US-female'], AVAILABLE_VOICES['en-US-male']]
  ).filter(Boolean);

  for (const voice of voiceVariants) {
    for (const phrase of phrases) {
      const label = `voice shortcut: ${phrase.label} (${voice})`;
      try {
        const outputPath = path.join(
          os.tmpdir(),
          `voice-shortcut-${phrase.label}-${Date.now()}.wav`
        );
        tempFiles.push(outputPath);

        const speakResult = await harness.synthesizeSpeech({
          text: phrase.text,
          voice,
          outputPath,
          agentId: ROOT_AGENT_ID,
          sessionId: `voice-shortcut-tts-${Date.now()}`,
        });

        const transcript = await transcribeAudio(harness, speakResult.outputPath);
        const transcriptLower = transcript.toLowerCase();
        for (const token of phrase.requiredTokens) {
          if (!transcriptLower.includes(token)) {
            throw new Error(`Transcript missing token "${token}" (${transcript})`);
          }
        }

        const sessionId = `voice-shortcut-${phrase.label}-${Date.now()}`;
        const events = await invokeChatStream(harness, transcript, sessionId);

        const toolEvent = events.find(
          e =>
            (e.type === 'tool_start' || e.type === 'tool_complete') &&
            (e.toolName === phrase.expectedTool || e.toolId === phrase.expectedTool)
        );
        if (!toolEvent) {
          throw new Error(`Tool event not found for ${phrase.expectedTool}`);
        }

        const chat = await harness.getChat(sessionId, { agentId: ROOT_AGENT_ID });
        const toolExecution = chat.conversation.toolExecutions.find(
          entry => entry.toolName === phrase.expectedTool
        );
        if (!toolExecution) {
          throw new Error(`Tool execution not found for ${phrase.expectedTool}`);
        }

        if (phrase.expectedTool === 'custom_spotify') {
          const errorText = JSON.stringify(toolExecution.result || {});
          if (toolExecution.isError && errorText.includes('not installed')) {
            console.log('⚠️ Spotify not installed, skipping playback assertion.');
            results.push({ name: label, passed: true, skipped: true });
            continue;
          }
          if (toolExecution.isError) {
            throw new Error(`Spotify tool failed: ${errorText}`);
          }
        } else if (toolExecution.isError) {
          throw new Error(`Tool failed: ${JSON.stringify(toolExecution.result || {})}`);
        }

        results.push({ name: label, passed: true });
      } catch (error: any) {
        results.push({ name: label, passed: false, error: error.message });
      }
    }
  }

  console.log('\n' + '='.repeat(50));
  console.log('📊 Test Results:\n');

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  for (const r of results) {
    if (r.passed && r.skipped) {
      console.log(`   ⚠️ ${r.name} (skipped)`);
    } else {
      console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
      if (!r.passed && r.error) {
        console.log(`      ${r.error}`);
      }
    }
  }

  console.log(`\n   ${passed}/${total} tests passed`);
  console.log('='.repeat(50));

  await cleanup();
  process.exit(results.some(r => !r.passed) ? 1 : 0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Voice shortcut E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(async error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
