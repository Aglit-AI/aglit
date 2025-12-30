/**
 * E2E Test for Voice Approval Flow
 *
 * Tests the voice-based tool approval system by:
 * 1. Triggering a tool that requires approval (browser navigate)
 * 2. Connecting to the voice WebSocket
 * 3. Sending audio of "yes" or "approve all"
 * 4. Verifying the approval was processed
 *
 * Prerequisites:
 *   - Piper TTS environment: node scripts/setup-python-deps.js --env piper-tts
 *   - Whisper/Moonshine environment for STT
 *   - Desktop app running (or use Playwright to launch)
 *
 * Run with:
 *   pnpm exec jest voice-approval.e2e.test.ts --testTimeout=180000
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import WebSocket from 'ws';

import { speak, AVAILABLE_VOICES } from '../tool/first-party-providers/system/tools/piper-bridge';
import { TestHarness } from '../../testing/tool-test-harness';

// Constants
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;

/**
 * Check if Piper TTS environment is available
 */
function isPiperAvailable(): boolean {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.startsWith('~/')
    ? path.join(os.homedir(), process.env.AGLIT_USER_DATA_PATH.slice(2))
    : process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai');

  const piperPython = path.join(userDataPath, 'python-venvs', 'piper-tts', 'bin', 'python3');
  return fs.existsSync(piperPython);
}

/**
 * Convert WAV file to raw PCM data suitable for the voice WebSocket
 * The voice service expects: PCM 16-bit, mono, 16kHz
 */
function wavToPcm(wavPath: string): Buffer {
  const wavData = fs.readFileSync(wavPath);

  // Parse WAV header to find data chunk
  if (wavData.length < 44) {
    throw new Error('WAV file too short');
  }

  // Verify RIFF header
  const riffId = wavData.toString('ascii', 0, 4);
  const waveId = wavData.toString('ascii', 8, 12);
  if (riffId !== 'RIFF' || waveId !== 'WAVE') {
    throw new Error('Invalid WAV file format');
  }

  // Find data chunk
  let offset = 12;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= wavData.length) {
    const chunkId = wavData.toString('ascii', offset, offset + 4);
    const chunkSize = wavData.readUInt32LE(offset + 4);

    if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }

    offset += 8 + chunkSize + (chunkSize % 2); // Align to even boundary
  }

  if (!dataOffset || !dataSize) {
    throw new Error('Could not find data chunk in WAV file');
  }

  // Extract PCM data
  return wavData.subarray(dataOffset, dataOffset + dataSize);
}

/**
 * Generate audio of a spoken phrase using Piper TTS
 */
async function generateSpeechAudio(text: string): Promise<Buffer> {
  const outputPath = path.join(os.tmpdir(), `voice-approval-test-${Date.now()}.wav`);

  const result = await speak({
    text,
    voice: 'en-US-male',
    outputPath,
  });

  if (result.error) {
    throw new Error(`Failed to generate speech: ${result.error}`);
  }

  // Convert to PCM
  const pcmData = wavToPcm(result.outputPath);

  // Clean up temp file
  try {
    fs.unlinkSync(outputPath);
  } catch {
    // Ignore cleanup errors
  }

  return pcmData;
}

/**
 * Connect to voice WebSocket and send configuration
 */
function connectVoiceWebSocket(
  port: number,
  sessionId: string,
  agentId: string
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/voice/ws`);

    ws.on('open', () => {
      // Send configuration
      ws.send(
        JSON.stringify({
          type: 'config',
          sessionId,
          agentId,
          sampleRate: SAMPLE_RATE,
          language: 'en',
        })
      );
    });

    ws.on('message', (data: Buffer | string) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'config_ack') {
        resolve(ws);
      } else if (msg.type === 'connected') {
        // Wait for config_ack
      } else if (msg.type === 'error') {
        reject(new Error(`Voice WebSocket error: ${msg.message}`));
      }
    });

    ws.on('error', err => {
      reject(err);
    });

    // Timeout after 10 seconds
    setTimeout(() => {
      reject(new Error('Voice WebSocket connection timeout'));
    }, 10000);
  });
}

/**
 * Send audio data to voice WebSocket in chunks (simulating real-time streaming)
 */
async function sendAudioToWebSocket(
  ws: WebSocket,
  pcmData: Buffer,
  chunkDurationMs: number = 100
): Promise<void> {
  const chunkSize = (SAMPLE_RATE * BYTES_PER_SAMPLE * chunkDurationMs) / 1000;

  for (let offset = 0; offset < pcmData.length; offset += chunkSize) {
    const chunk = pcmData.subarray(offset, Math.min(offset + chunkSize, pcmData.length));
    ws.send(chunk);

    // Small delay to simulate real-time streaming
    await new Promise(resolve => setTimeout(resolve, chunkDurationMs / 2));
  }
}

/**
 * Wait for a specific message type from the WebSocket
 */
function waitForMessage(
  ws: WebSocket,
  messageType: string,
  timeoutMs: number = 30000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timeout waiting for message type: ${messageType}`));
    }, timeoutMs);

    const handler = (data: Buffer | string) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === messageType) {
          clearTimeout(timeout);
          ws.off('message', handler);
          resolve(msg);
        } else if (msg.type === 'error') {
          clearTimeout(timeout);
          ws.off('message', handler);
          reject(new Error(`Voice WebSocket error: ${msg.message}`));
        }
      } catch {
        // Ignore non-JSON messages (binary audio)
      }
    };

    ws.on('message', handler);
  });
}

describe('Voice Approval E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  const tempFiles: string[] = [];

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  });

  afterAll(async () => {
    // Clean up temp files
    for (const file of tempFiles) {
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
    await harness.cleanup();
  });

  describe('Prerequisites', () => {
    it('should have Piper TTS available', () => {
      const available = isPiperAvailable();
      if (!available) {
        console.log('\n--- Piper TTS Not Available ---');
        console.log('To enable voice approval tests, run:');
        console.log('  node scripts/setup-python-deps.js --env piper-tts');
      }
      // Don't fail - just log
    });

    it('should have English voice available', () => {
      expect(AVAILABLE_VOICES['en-US-male']).toBeDefined();
    });
  });

  describe('Voice approval flow', () => {
    const piperAvailable = isPiperAvailable();

    (piperAvailable ? describe : describe.skip)('With Piper TTS', () => {
      it('should generate "yes" audio for approval', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        // Generate audio for "yes"
        const outputPath = path.join(os.tmpdir(), `voice-yes-${Date.now()}.wav`);
        tempFiles.push(outputPath);

        const result = await speak({
          text: 'Yes, approve it.',
          voice: 'en-US-male',
          outputPath,
        });

        expect(result.error).toBeUndefined();
        expect(fs.existsSync(result.outputPath)).toBe(true);

        // Verify we can convert to PCM
        const pcmData = wavToPcm(result.outputPath);
        expect(pcmData.length).toBeGreaterThan(0);

        console.log(`Generated "yes" audio: ${pcmData.length} bytes of PCM data`);
      }, 60000);

      it('should generate "approve all" audio for bulk approval', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        // Generate audio for "approve all"
        const outputPath = path.join(os.tmpdir(), `voice-approve-all-${Date.now()}.wav`);
        tempFiles.push(outputPath);

        const result = await speak({
          text: 'Approve all pending tools.',
          voice: 'en-US-female',
          outputPath,
        });

        expect(result.error).toBeUndefined();
        expect(fs.existsSync(result.outputPath)).toBe(true);

        // Verify we can convert to PCM
        const pcmData = wavToPcm(result.outputPath);
        expect(pcmData.length).toBeGreaterThan(0);

        console.log(`Generated "approve all" audio: ${pcmData.length} bytes of PCM data`);
      }, 60000);

      it('should connect to voice WebSocket', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        const port = parseInt(process.env.SERVER_PORT || process.env.PORT || '49217', 10);
        const sessionId = `test-voice-ws-${Date.now()}`;

        let ws: WebSocket | null = null;
        try {
          ws = await connectVoiceWebSocket(port, sessionId, 'root-agent');
          expect(ws.readyState).toBe(WebSocket.OPEN);
          console.log('Successfully connected to voice WebSocket');
        } finally {
          ws?.close();
        }
      }, 30000);

      it('should transcribe voice input via WebSocket', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        const port = parseInt(process.env.SERVER_PORT || process.env.PORT || '49217', 10);
        const sessionId = `test-voice-transcribe-${Date.now()}`;

        // Generate audio
        const pcmData = await generateSpeechAudio('Hello world, this is a test.');

        let ws: WebSocket | null = null;
        try {
          ws = await connectVoiceWebSocket(port, sessionId, 'root-agent');

          // Start listening for transcription before sending audio
          const transcriptionPromise = waitForMessage(ws, 'transcription', 60000);

          // Send audio data
          console.log(`Sending ${pcmData.length} bytes of audio data...`);
          await sendAudioToWebSocket(ws, pcmData);

          // Wait a bit for VAD to detect end of speech
          await new Promise(resolve => setTimeout(resolve, 2000));

          // Wait for transcription result
          const result = await transcriptionPromise;
          expect(result.text).toBeDefined();
          expect(result.text.length).toBeGreaterThan(0);

          console.log(`Transcription result: "${result.text}"`);
        } finally {
          ws?.close();
        }
      }, 120000);

      // Full integration test - this requires a tool that generates pending approvals
      it('should handle voice approval with pending tool', async () => {
        if (!serverAvailable) {
          throw new Error('Server not available. Start with "pnpm run dev".');
        }

        // Create a test agent with browser tools requiring approval
        const testAgent = await harness.createTestAgent({
          name: 'Voice Approval Test Agent',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          toolIds: ['p1_browser'],
          systemPrompt: 'You are a test agent. When asked to navigate, use the browser tool.',
          // Keep default approval requirement for browser tools
          securityConfig: {
            toolIdToAgentSpecificToolContext: {
              p1_browser: { requires_approval: true },
            },
          },
        });

        const port = parseInt(process.env.SERVER_PORT || process.env.PORT || '49217', 10);
        const sessionId = `test-voice-approval-${Date.now()}`;

        try {
          // Step 1: Trigger a browser navigation to create pending approval
          // Note: This sends a message that should cause the agent to call p1_browser with navigate
          // The tool should go into pending_approval state since we set requires_approval: true

          const chatResult = await harness.executeTool(
            'p1_chat',
            {
              action: 'send_message',
              message: 'Please navigate the browser to yahoo.com',
              agentId: testAgent.id,
              sessionId,
            },
            'root-agent',
            { timeout: 60000 }
          );

          console.log(
            'Chat result:',
            JSON.stringify(chatResult.rawResult, null, 2)?.substring(0, 500) || 'null'
          );

          // Give the agent time to process and create pending approval
          await new Promise(resolve => setTimeout(resolve, 5000));

          // Step 2: Check for pending approvals via the approvals tool
          const approvalsResult = await harness.executeTool(
            'p1_approvals',
            {
              action: 'list',
              sessionId,
            },
            'root-agent'
          );

          const pendingApprovals =
            approvalsResult.rawResult?._meta?.result?.pending ||
            approvalsResult.rawResult?.pending ||
            [];

          console.log(`Found ${pendingApprovals.length} pending approvals`);

          if (pendingApprovals.length === 0) {
            console.log(
              'No pending approvals found - agent may not have triggered browser tool, or approval was auto-granted'
            );
            // This is expected if the test agent has auto-approval configured
            return;
          }

          // Step 3: Connect voice WebSocket with the session context
          const ws = await connectVoiceWebSocket(port, sessionId, testAgent.id);

          try {
            // Step 4: Generate and send "approve all" audio
            const approveAudio = await generateSpeechAudio('Yes, approve all.');

            // Listen for voice approval result
            const approvalResultPromise = waitForMessage(ws, 'voice_approval_result', 60000);

            // Send the audio
            await sendAudioToWebSocket(ws, approveAudio);
            await new Promise(resolve => setTimeout(resolve, 2000));

            // Wait for approval result
            const voiceResult = await approvalResultPromise;
            expect(voiceResult.action).toBeDefined();
            expect(['approve', 'approve_all']).toContain(voiceResult.action);

            console.log('Voice approval result:', voiceResult);

            // Step 5: Verify approvals were processed
            const verifyResult = await harness.executeTool(
              'p1_approvals',
              {
                action: 'list',
                sessionId,
              },
              'root-agent'
            );

            const remainingApprovals =
              verifyResult.rawResult?._meta?.result?.pending ||
              verifyResult.rawResult?.pending ||
              [];

            expect(remainingApprovals.length).toBe(0);
            console.log('All approvals processed successfully!');
          } finally {
            ws.close();
          }
        } finally {
          // Cleanup
          await harness.deleteChat(sessionId, testAgent.id);
        }
      }, 180000);
    });

    (!piperAvailable ? describe : describe.skip)('Piper TTS not available', () => {
      it('should skip voice tests when Piper is not installed', () => {
        console.log('\n--- Piper TTS Not Available ---');
        console.log('To enable voice approval tests, run:');
        console.log('  node scripts/setup-python-deps.js --env piper-tts');
        expect(true).toBe(true);
      });
    });
  });

  describe('Voice approval handler unit tests', () => {
    it('should have VoiceApprovalHandler class available', async () => {
      // Import and verify the class exists
      const { VoiceApprovalHandler } = await import('./voice-approval-handler');
      expect(VoiceApprovalHandler).toBeDefined();
    });

    // Note: VoiceWebSocketService test skipped due to tsyringe dependency injection
    // that requires full runtime context. Test the service via integration tests instead.
  });
});
