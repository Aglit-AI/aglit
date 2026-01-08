/**
 * Voice Session Service E2E Tests
 *
 * Tests the voice-session-service which orchestrates:
 * - STT (Speech-to-Text) via Moonshine/Whisper
 * - TTS (Text-to-Speech) via Kokoro
 *
 * Test categories:
 * - Latency: STT and TTS response times
 * - Consistency: Multiple calls should have consistent performance
 * - Full loop: Complete STT → TTS pipeline
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/voice/voice-session-service.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running (pnpm run dev)
 * - Test audio files in ~/.aglit-ai-dev/logs/voice-debug/ (or will generate synthetic)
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

// Latency targets (in milliseconds)
const LATENCY_TARGETS = {
  stt: 2000, // STT should complete in <2s
  tts: 2000, // TTS should complete in <2s (warmed up)
  ttsFirstCall: 5000, // First TTS call may be slower
  totalVoiceLoop: 5000, // Full voice loop (STT + TTS) without LLM
};

interface PipelineResult {
  testName: string;
  sttLatencyMs: number;
  transcriptionText: string;
  llmLatencyMs?: number;
  llmResponse?: string;
  ttsLatencyMs?: number;
  totalLatencyMs: number;
  passed: boolean;
  error?: string;
}

const results: PipelineResult[] = [];

/**
 * Generate a simple test WAV file with a sine wave (simulates speech)
 */
function generateTestAudio(durationMs: number = 1000): Buffer {
  const sampleRate = 16000;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const frequency = 440; // A4 note

  // WAV header (44 bytes)
  const header = Buffer.alloc(44);
  const dataSize = numSamples * 2; // 16-bit samples
  const fileSize = dataSize + 36;

  // RIFF header
  header.write('RIFF', 0);
  header.writeUInt32LE(fileSize, 4);
  header.write('WAVE', 8);

  // fmt chunk
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample

  // data chunk
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  // Generate audio data (simple sine wave)
  const data = Buffer.alloc(dataSize);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.sin(2 * Math.PI * frequency * t) * 0.5;
    const intSample = Math.floor(sample * 32767);
    data.writeInt16LE(intSample, i * 2);
  }

  return Buffer.concat([header, data]);
}

/**
 * Test 1: STT Latency - Send audio via WebSocket and measure transcription time
 */
async function testSTTLatency(): Promise<{
  latencyMs: number;
  text: string;
  error?: string;
}> {
  return new Promise(resolve => {
    const sessionId = `stt-test-${Date.now()}`;
    const wsUrl = `${CONFIG.wsUrl}/voice/ws`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      resolve({
        latencyMs: 0,
        text: '',
        error: `WebSocket connection failed: ${err}`,
      });
      return;
    }

    let transcriptionReceived = false;
    let transcriptionText = '';
    let audioSentTime = 0;

    const timeout = setTimeout(() => {
      if (!transcriptionReceived) {
        ws.close();
        resolve({
          latencyMs: Date.now() - audioSentTime,
          text: '',
          error: 'Timeout waiting for transcription (30s)',
        });
      }
    }, 30000);

    ws.on('open', () => {
      // Send config
      ws.send(
        JSON.stringify({
          type: 'config',
          sessionId,
          agentId: CONFIG.agentId,
          sampleRate: 16000,
        })
      );

      // Find or generate test audio
      let audioData: Buffer;

      const audioFiles = fs.existsSync(VOICE_DEBUG_DIR)
        ? fs.readdirSync(VOICE_DEBUG_DIR).filter(f => f.endsWith('.wav'))
        : [];

      if (audioFiles.length > 0) {
        // Use existing test audio
        const audioPath = path.join(VOICE_DEBUG_DIR, audioFiles[0]);
        const fullAudio = fs.readFileSync(audioPath);
        audioData = fullAudio.slice(44); // Skip WAV header
        console.log(`  Using existing audio: ${audioFiles[0]}`);
      } else {
        // Generate synthetic audio
        const fullAudio = generateTestAudio(2000);
        audioData = fullAudio.slice(44);
        console.log('  Using synthetic audio (2s sine wave)');
      }

      // Send audio in chunks
      const chunkSize = 8192;
      for (let i = 0; i < audioData.length; i += chunkSize) {
        const chunk = audioData.slice(i, i + chunkSize);
        ws.send(chunk);
      }

      audioSentTime = Date.now();

      // Signal end of audio
      ws.send(JSON.stringify({ type: 'stop' }));
    });

    ws.on('message', data => {
      try {
        const msg = JSON.parse(data.toString());

        if (msg.type === 'transcription' && msg.text) {
          transcriptionReceived = true;
          transcriptionText = msg.text;
          const latency = Date.now() - audioSentTime;

          clearTimeout(timeout);
          ws.close();

          resolve({
            latencyMs: latency,
            text: transcriptionText,
          });
        }

        if (msg.type === 'error') {
          clearTimeout(timeout);
          ws.close();
          resolve({
            latencyMs: Date.now() - audioSentTime,
            text: '',
            error: msg.message || 'Unknown error',
          });
        }
      } catch {
        // Binary data, ignore
      }
    });

    ws.on('error', err => {
      clearTimeout(timeout);
      resolve({
        latencyMs: 0,
        text: '',
        error: `WebSocket error: ${err.message}`,
      });
    });

    ws.on('close', () => {
      if (!transcriptionReceived) {
        clearTimeout(timeout);
        resolve({
          latencyMs: Date.now() - audioSentTime,
          text: '',
          error: 'WebSocket closed without transcription',
        });
      }
    });
  });
}

/**
 * Test 2: TTS Latency - Call avatar speak and measure synthesis time
 */
async function testTTSLatency(
  text: string,
  testName: string = 'TTS'
): Promise<{
  latencyMs: number;
  audioPath?: string;
  error?: string;
}> {
  const startTime = Date.now();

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
            x_aglit_tool_reason: `E2E test: ${testName}`,
            __userInitiated: true, // Bypass approval flow
          },
        },
        _meta: { sessionId: 'hidden' },
      }),
    }
    );

    const latency = Date.now() - startTime;

    if (!response.ok) {
      return { latencyMs: latency, error: `HTTP ${response.status}` };
    }

    const payload = await response.json();

    // Handle JSON-RPC error response
    if (payload?.error) {
      return { latencyMs: latency, error: payload.error.message || JSON.stringify(payload.error) };
    }

    // Extract the actual result from JSON-RPC response
    const toolResult = payload?.result ?? payload;
    if (toolResult?.isError) {
      const errorText = Array.isArray(toolResult.content)
        ? toolResult.content.map((c: any) => c.text).join('\n')
        : 'TTS failed';
      return { latencyMs: latency, error: errorText };
    }

    return {
      latencyMs: latency,
      audioPath: toolResult?._meta?.audioPath,
    };
  } catch (err) {
    return {
      latencyMs: Date.now() - startTime,
      error: err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

/**
 * Test 3: Full Voice Loop - STT → TTS (no LLM)
 */
async function testVoiceLoop(): Promise<PipelineResult> {
  console.log('\n🔄 Testing Full Voice Loop (STT → TTS)...');

  const startTime = Date.now();

  // Step 1: STT
  console.log('  Step 1: STT...');
  const sttResult = await testSTTLatency();

  if (sttResult.error) {
    return {
      testName: 'Voice Loop',
      sttLatencyMs: sttResult.latencyMs,
      transcriptionText: '',
      totalLatencyMs: Date.now() - startTime,
      passed: false,
      error: `STT failed: ${sttResult.error}`,
    };
  }

  console.log(`  STT: ${sttResult.latencyMs}ms → "${sttResult.text.slice(0, 50)}..."`);

  // Step 2: TTS with the transcription (or a fallback)
  const textToSpeak = sttResult.text || 'Hello, this is a test response.';
  console.log('  Step 2: TTS...');
  const ttsResult = await testTTSLatency(textToSpeak, 'Voice Loop');

  if (ttsResult.error) {
    return {
      testName: 'Voice Loop',
      sttLatencyMs: sttResult.latencyMs,
      transcriptionText: sttResult.text,
      ttsLatencyMs: ttsResult.latencyMs,
      totalLatencyMs: Date.now() - startTime,
      passed: false,
      error: `TTS failed: ${ttsResult.error}`,
    };
  }

  console.log(`  TTS: ${ttsResult.latencyMs}ms`);

  const totalLatency = Date.now() - startTime;
  const passed = totalLatency < LATENCY_TARGETS.totalVoiceLoop;

  return {
    testName: 'Voice Loop',
    sttLatencyMs: sttResult.latencyMs,
    transcriptionText: sttResult.text,
    ttsLatencyMs: ttsResult.latencyMs,
    totalLatencyMs: totalLatency,
    passed,
  };
}

/**
 * Test 4: TTS Warmup Consistency - Multiple TTS calls should be consistently fast
 */
async function testTTSWarmup(): Promise<PipelineResult[]> {
  console.log('\n🔥 Testing TTS Warmup Consistency...');

  const results: PipelineResult[] = [];
  const testPhrases = [
    'Hello',
    'How can I help you today?',
    'Let me think about that for a moment.',
    'Sure, I can help with that.',
    'Is there anything else you need?',
  ];

  for (let i = 0; i < testPhrases.length; i++) {
    const phrase = testPhrases[i];
    console.log(`  Call ${i + 1}/${testPhrases.length}: "${phrase.slice(0, 30)}..."`);

    const result = await testTTSLatency(phrase, `Warmup ${i + 1}`);

    const isFirstCall = i === 0;
    const target = isFirstCall ? LATENCY_TARGETS.ttsFirstCall : LATENCY_TARGETS.tts;
    const passed = !result.error && result.latencyMs < target;

    results.push({
      testName: `TTS Call ${i + 1}`,
      sttLatencyMs: 0,
      transcriptionText: phrase,
      ttsLatencyMs: result.latencyMs,
      totalLatencyMs: result.latencyMs,
      passed,
      error: result.error,
    });

    console.log(
      `    ${passed ? '✅' : '❌'} ${result.latencyMs}ms ${result.error ? `(${result.error})` : ''}`
    );

    // Small delay between calls
    await new Promise(r => setTimeout(r, 500));
  }

  return results;
}

/**
 * Test 5: STT Consistency - Multiple STT calls should be consistently fast
 */
async function testSTTConsistency(): Promise<PipelineResult[]> {
  console.log('\n🎤 Testing STT Consistency...');

  const results: PipelineResult[] = [];

  for (let i = 0; i < 3; i++) {
    console.log(`  Call ${i + 1}/3...`);

    const result = await testSTTLatency();
    const passed = !result.error && result.latencyMs < LATENCY_TARGETS.stt;

    results.push({
      testName: `STT Call ${i + 1}`,
      sttLatencyMs: result.latencyMs,
      transcriptionText: result.text,
      totalLatencyMs: result.latencyMs,
      passed,
      error: result.error,
    });

    console.log(
      `    ${passed ? '✅' : '❌'} ${result.latencyMs}ms → "${result.text.slice(0, 30)}..." ${result.error ? `(${result.error})` : ''}`
    );

    // Small delay between calls
    await new Promise(r => setTimeout(r, 1000));
  }

  return results;
}

/**
 * Main test runner
 */
async function main(): Promise<void> {
  console.log('🎤 Voice Pipeline E2E Latency Test\n');
  console.log(`Base URL: ${CONFIG.baseUrl}`);
  console.log(`WebSocket URL: ${CONFIG.wsUrl}`);
  console.log('');

  // Check server availability
  try {
    const healthCheck = await fetch(`${CONFIG.baseUrl}/health`);
    if (!healthCheck.ok) {
      throw new Error(`Server returned ${healthCheck.status}`);
    }
    console.log('✅ Server is available\n');
  } catch (err) {
    console.error('❌ Server not available. Start with: pnpm run dev');
    console.error(`   Error: ${err}`);
    process.exit(1);
  }

  // Run tests
  console.log('='.repeat(60));
  console.log('RUNNING TESTS');
  console.log('='.repeat(60));

  // Test 1: TTS Warmup
  const ttsWarmupResults = await testTTSWarmup();
  results.push(...ttsWarmupResults);

  // Test 2: STT Consistency
  const sttResults = await testSTTConsistency();
  results.push(...sttResults);

  // Test 3: Full Voice Loop
  const voiceLoopResult = await testVoiceLoop();
  results.push(voiceLoopResult);

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY');
  console.log('='.repeat(60));

  const passed = results.filter(r => r.passed);
  const failed = results.filter(r => !r.passed);

  // Calculate averages
  const ttsResults = results.filter(r => r.testName.startsWith('TTS') && r.ttsLatencyMs);
  const avgTTS =
    ttsResults.length > 0
      ? ttsResults.reduce((sum, r) => sum + (r.ttsLatencyMs || 0), 0) / ttsResults.length
      : 0;

  const sttOnlyResults = results.filter(r => r.testName.startsWith('STT'));
  const avgSTT =
    sttOnlyResults.length > 0
      ? sttOnlyResults.reduce((sum, r) => sum + r.sttLatencyMs, 0) / sttOnlyResults.length
      : 0;

  console.log('\n📊 Latency Averages:');
  console.log(`   STT: ${avgSTT.toFixed(0)}ms (target: <${LATENCY_TARGETS.stt}ms)`);
  console.log(`   TTS: ${avgTTS.toFixed(0)}ms (target: <${LATENCY_TARGETS.tts}ms after warmup)`);

  console.log('\n📊 Target Checks:');
  console.log(`   STT < ${LATENCY_TARGETS.stt}ms: ${avgSTT < LATENCY_TARGETS.stt ? '✅' : '❌'}`);
  console.log(`   TTS < ${LATENCY_TARGETS.tts}ms: ${avgTTS < LATENCY_TARGETS.tts ? '✅' : '❌'}`);

  if (failed.length > 0) {
    console.log('\n❌ Failed Tests:');
    for (const r of failed) {
      console.log(`   ${r.testName}: ${r.error || `${r.totalLatencyMs}ms exceeded target`}`);
    }
  }

  console.log(`\n✅ Passed: ${passed.length}/${results.length}`);
  console.log(`❌ Failed: ${failed.length}/${results.length}`);

  // Exit with error if critical tests failed
  const criticalFailures = failed.filter(
    r => r.testName === 'Voice Loop' || r.testName.includes('STT')
  );
  if (criticalFailures.length > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
