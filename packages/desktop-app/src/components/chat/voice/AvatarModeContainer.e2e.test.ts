/**
 * AvatarModeContainer E2E Test
 *
 * Tests the full voice pipeline from frontend perspective:
 * 1. Connect to voice WebSocket
 * 2. Send audio → receive transcription
 * 3. Send transcription to chat API → receive LLM response
 * 4. Verify TTS is triggered with response
 *
 * This test reproduces the bug where saying something doesn't render
 * a response in the avatar container.
 *
 * Run with:
 *   npx tsx packages/desktop-app/src/components/chat/avatar/AvatarModeContainer.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running (pnpm run dev)
 */

import WebSocket from 'ws';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createIpcFetch } from '@aglit-ai/sdk';

// Configuration
const CONFIG = {
  baseUrl: process.env.AGLIT_API_URL || 'http://localhost:49217',
  wsUrl: process.env.AGLIT_WS_URL || 'ws://localhost:49217',
  agentId: 'root-agent',
};
const ipcFetch = createIpcFetch();

// Test audio directory
const VOICE_DEBUG_DIR = path.join(
  os.homedir(),
  process.env.NODE_ENV === 'production' ? '.aglit-ai' : '.aglit-ai-dev',
  'logs',
  'voice-debug'
);

interface TestResult {
  step: string;
  success: boolean;
  latencyMs?: number;
  data?: any;
  error?: string;
}

const results: TestResult[] = [];

function log(message: string, data?: any): void {
  const timestamp = new Date().toISOString().slice(11, 23);
  console.log(`[${timestamp}] ${message}`, data ? JSON.stringify(data, null, 2) : '');
}

function logStep(
  step: string,
  success: boolean,
  latencyMs?: number,
  data?: any,
  error?: string
): void {
  const icon = success ? '✅' : '❌';
  log(`${icon} ${step}${latencyMs ? ` (${latencyMs}ms)` : ''}${error ? `: ${error}` : ''}`);
  results.push({ step, success, latencyMs, data, error });
}

/**
 * Generate a simple test WAV file with speech-like audio
 */
function generateTestAudio(durationMs: number = 1000): Buffer {
  const sampleRate = 16000;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const frequency = 200; // Lower frequency, more speech-like

  // WAV header (44 bytes)
  const header = Buffer.alloc(44);
  const dataSize = numSamples * 2;
  const fileSize = dataSize + 36;

  header.write('RIFF', 0);
  header.writeUInt32LE(fileSize, 4);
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
  header.writeUInt32LE(dataSize, 40);

  // Generate audio with some variation (more speech-like)
  const data = Buffer.alloc(dataSize);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    // Mix multiple frequencies for more natural sound
    const sample =
      Math.sin(2 * Math.PI * frequency * t) * 0.3 +
      Math.sin(2 * Math.PI * frequency * 1.5 * t) * 0.2 +
      Math.sin(2 * Math.PI * frequency * 2 * t) * 0.1;
    const intSample = Math.floor(sample * 32767);
    data.writeInt16LE(intSample, i * 2);
  }

  return Buffer.concat([header, data]);
}

/**
 * Step 1: Test voice WebSocket connection and transcription
 */
async function testVoiceWebSocket(): Promise<{ transcription: string | null; error?: string }> {
  return new Promise(resolve => {
    const startTime = Date.now();
    const sessionId = `e2e-test-${Date.now()}`;
    const wsUrl = `${CONFIG.wsUrl}/voice/ws`;

    log('Connecting to voice WebSocket...', { wsUrl });

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      logStep('WebSocket Connect', false, 0, null, `Connection failed: ${err}`);
      resolve({ transcription: null, error: `Connection failed: ${err}` });
      return;
    }

    let transcription: string | null = null;
    let audioSentTime = 0;

    const timeout = setTimeout(() => {
      ws.close();
      logStep('Voice Transcription', false, Date.now() - startTime, null, 'Timeout (30s)');
      resolve({ transcription: null, error: 'Timeout waiting for transcription' });
    }, 30000);

    ws.on('open', () => {
      const connectTime = Date.now() - startTime;
      logStep('WebSocket Connect', true, connectTime);

      // Send config
      const config = {
        type: 'config',
        sessionId,
        agentId: CONFIG.agentId,
        sampleRate: 16000,
      };
      ws.send(JSON.stringify(config));
      log('Sent config', config);

      // Find or generate test audio
      let audioData: Buffer;
      const audioFiles = fs.existsSync(VOICE_DEBUG_DIR)
        ? fs.readdirSync(VOICE_DEBUG_DIR).filter(f => f.endsWith('.wav'))
        : [];

      if (audioFiles.length > 0) {
        const audioPath = path.join(VOICE_DEBUG_DIR, audioFiles[0]);
        const fullAudio = fs.readFileSync(audioPath);
        audioData = fullAudio.slice(44); // Skip WAV header
        log(`Using existing audio: ${audioFiles[0]} (${audioData.length} bytes)`);
      } else {
        const fullAudio = generateTestAudio(2000);
        audioData = fullAudio.slice(44);
        log(`Using synthetic audio (${audioData.length} bytes)`);
      }

      // Send audio in chunks
      const chunkSize = 8192;
      for (let i = 0; i < audioData.length; i += chunkSize) {
        const chunk = audioData.slice(i, i + chunkSize);
        ws.send(chunk);
      }
      audioSentTime = Date.now();
      log(`Sent ${audioData.length} bytes of audio`);

      // Signal end of audio
      ws.send(JSON.stringify({ type: 'stop' }));
    });

    ws.on('message', data => {
      try {
        const msg = JSON.parse(data.toString());
        log('Received message', msg);

        if (msg.type === 'transcription' && msg.text) {
          transcription = msg.text;
          const latency = Date.now() - audioSentTime;
          logStep('Voice Transcription', true, latency, { text: transcription });
          clearTimeout(timeout);
          ws.close();
          resolve({ transcription });
        }

        if (msg.type === 'error') {
          clearTimeout(timeout);
          ws.close();
          logStep('Voice Transcription', false, Date.now() - startTime, null, msg.message);
          resolve({ transcription: null, error: msg.message });
        }
      } catch {
        // Binary data, ignore
      }
    });

    ws.on('error', err => {
      clearTimeout(timeout);
      logStep('WebSocket Error', false, 0, null, err.message);
      resolve({ transcription: null, error: err.message });
    });

    ws.on('close', () => {
      if (!transcription) {
        clearTimeout(timeout);
      }
    });
  });
}

/**
 * Step 2: Send transcription to chat API and get response
 */
async function testChatSendMessage(text: string): Promise<{
  response: string | null;
  sessionId: string | null;
  error?: string;
}> {
  const startTime = Date.now();
  log('Sending message to chat API...', { text });

  try {
    // First, initialize a session
    const initResponse = await fetch(
      `${CONFIG.baseUrl}/agents/${encodeURIComponent(CONFIG.agentId)}/sessions/init`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }
    );

    if (!initResponse.ok) {
      const errorText = await initResponse.text();
      const error = `Init failed: HTTP ${initResponse.status} - ${errorText}`;
      logStep('Chat Init', false, Date.now() - startTime, null, error);
      return { response: null, sessionId: null, error };
    }

    const initData = await initResponse.json();
    const sessionId = initData.sessionId;
    logStep('Chat Init', true, Date.now() - startTime, { sessionId });

    // Enable voice mode for the session (optional, don't fail if this doesn't work)
    try {
      const voiceModeResponse = await fetch(
        `${CONFIG.baseUrl}/chats/${encodeURIComponent(CONFIG.agentId)}/${encodeURIComponent(sessionId)}/voice-mode`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ voiceMode: true }),
        }
      );
      if (voiceModeResponse.ok) {
        log('Voice mode enabled for session');
      } else {
        log('Voice mode enable failed (non-blocking)', { status: voiceModeResponse.status });
      }
    } catch (vmErr) {
      log('Voice mode enable error (non-blocking)', { error: String(vmErr) });
    }

    // Send the message via streaming endpoint
    const sendStartTime = Date.now();
    const sendResponse = await fetch(
      `${CONFIG.baseUrl}/chats/${encodeURIComponent(CONFIG.agentId)}/stream`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: text,
          sessionId,
        }),
      }
    );

    if (!sendResponse.ok) {
      const errorText = await sendResponse.text();
      const error = `Send failed: HTTP ${sendResponse.status} - ${errorText}`;
      logStep('Chat Send', false, Date.now() - sendStartTime, null, error);
      return { response: null, sessionId, error };
    }

    // Process SSE stream to get response
    const contentType = sendResponse.headers.get('content-type');
    let response = '';

    if (contentType?.includes('text/event-stream') && sendResponse.body) {
      const decoder = new TextDecoder();
      let buffer = '';

      for await (const chunk of sendResponse.body as any) {
        const text = decoder.decode(chunk as BufferSource, { stream: true });
        buffer += text;

        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6);
          if (data === '[DONE]') continue;

          try {
            const event = JSON.parse(data);

            // Handle various SSE event formats
            if (event.type === 'text_delta' && event.delta) {
              // Main text streaming format
              response += event.delta;
            } else if (event.type === 'text' && event.content) {
              response += event.content;
            } else if (event.type === 'message_complete' && event.content) {
              response = event.content;
            } else if (event.type === 'content_block_delta' && event.delta?.text) {
              response += event.delta.text;
            } else if (event.type === 'content' && event.text) {
              response += event.text;
            } else if (event.content && typeof event.content === 'string') {
              // Fallback: any event with string content
              response += event.content;
            }
          } catch {
            // Ignore parse errors
          }
        }
      }
    } else {
      const jsonData = await sendResponse.json();
      response = jsonData.response || jsonData.content || jsonData.text || '';
    }

    logStep('Chat Send', true, Date.now() - sendStartTime, {
      responseLength: response?.length,
      preview: response?.slice(0, 100),
    });

    return { response, sessionId };
  } catch (err) {
    const error =
      err instanceof Error ? `${err.message} (${err.cause || 'no cause'})` : 'Unknown error';
    logStep('Chat API', false, Date.now() - startTime, null, error);
    return { response: null, sessionId: null, error };
  }
}

/**
 * Step 3: Trigger TTS for the response
 */
async function testTTSSpeak(text: string): Promise<{ audioPath: string | null; error?: string }> {
  const startTime = Date.now();
  log('Triggering TTS...', { text: text.slice(0, 50) + '...' });

  try {
    const response = await ipcFetch(
      `http://ipc/agents/${encodeURIComponent(CONFIG.agentId)}/tools/execute`,
      {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        params: {
          name: 'p1_avatar',
          arguments: {
            action: 'speak',
            text,
            x_aglit_tool_reason: 'E2E test: TTS',
            __userInitiated: true,
          },
        },
        _meta: { sessionId: 'hidden' },
      }),
    }
    );

    const latency = Date.now() - startTime;

    if (!response.ok) {
      logStep('TTS Speak', false, latency, null, `HTTP ${response.status}`);
      return { audioPath: null, error: `HTTP ${response.status}` };
    }

    const payload = await response.json();
    const toolResult = payload?.result ?? payload;

    if (toolResult?.isError) {
      const errorText = Array.isArray(toolResult.content)
        ? toolResult.content.map((c: any) => c.text).join('\n')
        : 'TTS failed';
      logStep('TTS Speak', false, latency, null, errorText);
      return { audioPath: null, error: errorText };
    }

    // Check various paths for audio info
    const audioPath = toolResult?._meta?.audioPath || toolResult?.audioPath || toolResult?.path;
    const hasAudio = audioPath || toolResult?._meta?.success || toolResult?.success;
    logStep('TTS Speak', true, latency, { audioPath, hasAudio });
    return { audioPath: audioPath || (hasAudio ? 'audio-generated' : null) };
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Unknown error';
    logStep('TTS Speak', false, Date.now() - startTime, null, error);
    return { audioPath: null, error };
  }
}

/**
 * Full voice pipeline test
 */
async function testFullVoicePipeline(): Promise<void> {
  console.log('\n' + '='.repeat(60));
  console.log('AVATAR MODE VOICE PIPELINE E2E TEST');
  console.log('='.repeat(60) + '\n');

  log('Testing full voice pipeline: Audio → STT → LLM → TTS');
  log(`Base URL: ${CONFIG.baseUrl}`);
  log(`WebSocket URL: ${CONFIG.wsUrl}`);
  console.log('');

  // Check server availability
  try {
    const healthCheck = await fetch(`${CONFIG.baseUrl}/health`);
    if (!healthCheck.ok) {
      throw new Error(`Server returned ${healthCheck.status}`);
    }
    logStep('Server Health', true);
  } catch (err) {
    logStep('Server Health', false, 0, null, `${err}`);
    console.error('\n❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  console.log('\n--- Step 1: Voice WebSocket (Audio → Transcription) ---\n');
  const sttResult = await testVoiceWebSocket();

  if (!sttResult.transcription) {
    console.log('\n❌ Voice transcription failed - cannot continue pipeline');
    console.log('   This is where the bug occurs: no transcription = no user text displayed\n');
  } else {
    console.log(`\n✅ Got transcription: "${sttResult.transcription}"\n`);

    console.log('--- Step 2: Chat API (Transcription → LLM Response) ---\n');
    const chatResult = await testChatSendMessage(sttResult.transcription);

    if (!chatResult.response) {
      console.log('\n❌ Chat API failed - no response to speak');
    } else {
      console.log(`\n✅ Got LLM response: "${chatResult.response.slice(0, 100)}..."\n`);

      console.log('--- Step 3: TTS (Response → Audio) ---\n');
      const ttsResult = await testTTSSpeak(chatResult.response.slice(0, 200)); // Limit for speed

      if (ttsResult.error) {
        console.log(`\n❌ TTS failed: ${ttsResult.error}`);
      } else if (ttsResult.audioPath) {
        console.log(`\n✅ TTS completed: ${ttsResult.audioPath}\n`);
      } else {
        console.log('\n✅ TTS completed (audio generated)\n');
      }
    }
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY');
  console.log('='.repeat(60) + '\n');

  const passed = results.filter(r => r.success);
  const failed = results.filter(r => !r.success);

  console.log('Pipeline Steps:');
  for (const result of results) {
    const icon = result.success ? '✅' : '❌';
    const latency = result.latencyMs ? ` (${result.latencyMs}ms)` : '';
    console.log(`  ${icon} ${result.step}${latency}${result.error ? ` - ${result.error}` : ''}`);
  }

  console.log(`\n✅ Passed: ${passed.length}/${results.length}`);
  console.log(`❌ Failed: ${failed.length}/${results.length}\n`);

  // Diagnosis
  if (failed.length > 0) {
    console.log('🔍 Diagnosis:');
    const failedSteps = failed.map(r => r.step);

    if (failedSteps.includes('WebSocket Connect')) {
      console.log(
        '   - Voice WebSocket not connecting. Check if voice server is running on port 49218.'
      );
    }
    if (failedSteps.includes('Voice Transcription')) {
      console.log('   - STT not producing transcription. Check Moonshine/Whisper backend.');
      console.log('   - This causes: User text not appearing in avatar container.');
    }
    if (failedSteps.includes('Chat Send')) {
      console.log('   - LLM not responding. Check provider configuration.');
      console.log('   - This causes: No response to speak.');
    }
    if (failedSteps.includes('TTS Speak')) {
      console.log('   - TTS failing. Check Kokoro server.');
      console.log('   - This causes: Avatar not speaking.');
    }
    console.log('');
  }

  process.exit(failed.length > 0 ? 1 : 0);
}

// Run the test
testFullVoicePipeline().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
