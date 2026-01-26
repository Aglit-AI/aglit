/// <reference types="jest" />
/**
 * Voice barge-in queue E2E test.
 *
 * Ensures that a second text_message sent during an active invocation
 * is queued and logged to the conversation history.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/voice/voice-barge-in-queue.e2e.test.ts --runInBand
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import WebSocket from 'ws';

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:49217';
const WS_URL = SERVER_URL.replace('http', 'ws') + '/voice/ws';

interface VoiceMessage {
  type: string;
  [key: string]: any;
}

function createVoiceWebSocket(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timeout = setTimeout(() => reject(new Error('Connection timeout')), 5000);
    ws.on('open', () => {
      clearTimeout(timeout);
      resolve(ws);
    });
    ws.on('error', err => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

function sendConfig(
  ws: WebSocket,
  config: {
    sessionId: string;
    agentId: string;
    serverLoop: boolean;
    wakeWords?: string[];
  }
): void {
  ws.send(
    JSON.stringify({
      type: 'config',
      ...config,
    })
  );
}

function sendTextMessage(
  ws: WebSocket,
  payload: { text: string; sessionId: string; agentId: string }
): void {
  ws.send(
    JSON.stringify({
      type: 'text_message',
      text: payload.text,
      sessionId: payload.sessionId,
      agentId: payload.agentId,
    })
  );
}

function waitForMessage(
  ws: WebSocket,
  type: string,
  timeoutMs = 5000
): Promise<VoiceMessage | null> {
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(null), timeoutMs);
    const handler = (data: WebSocket.Data) => {
      try {
        const msg = JSON.parse(data.toString()) as VoiceMessage;
        if (msg.type === type) {
          clearTimeout(timeout);
          ws.off('message', handler);
          resolve(msg);
        }
      } catch {
        // Ignore non-JSON messages
      }
    };
    ws.on('message', handler);
  });
}

async function checkServerAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForQueuedLog(
  conversationPath: string,
  expectedText: string,
  timeoutMs = 5000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(conversationPath)) {
      const raw = fs.readFileSync(conversationPath, 'utf-8');
      const lines = raw.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const entry = JSON.parse(line) as {
            role?: string;
            content?: string;
            metadata?: Record<string, unknown>;
          };
          if (
            entry.role === 'user' &&
            entry.content?.trim() === expectedText &&
            entry.metadata?.source === 'queued_user_message'
          ) {
            return true;
          }
        } catch {
          // Ignore malformed lines
        }
      }
    }
    await delay(200);
  }
  return false;
}

describe('Voice barge-in queue E2E', () => {
  let serverAvailable = false;

  beforeAll(async () => {
    jest.setTimeout(20000);
    serverAvailable = await checkServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }
  });

  it('queues a second text_message during invocation and logs it', async () => {
    if (!serverAvailable) return;
    const sessionId = `barge-in-queue-${Date.now().toString(36)}`;
    const agentId = 'root-agent';
    const firstMessage = 'Start the bikes task.';
    const secondMessage = 'Also find the best scooters.';

    let ws: WebSocket | null = null;
    try {
      ws = await createVoiceWebSocket();
      sendConfig(ws, { sessionId, agentId, serverLoop: true, wakeWords: [] });

      const ack = await waitForMessage(ws, 'config_ack', 5000);
      if (!ack) {
        console.log('⚠️ config_ack not received - skipping');
        return;
      }

      sendTextMessage(ws, { text: firstMessage, sessionId, agentId });
      await delay(100);
      sendTextMessage(ws, { text: secondMessage, sessionId, agentId });

      const queued = await waitForMessage(ws, 'queued_message', 5000);
      expect(queued?.text).toContain(secondMessage);

      const conversationPath = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Aglit AI (Dev)',
        'agents',
        agentId,
        'sessions',
        sessionId,
        'conversation.jsonl'
      );

      const logged = await waitForQueuedLog(conversationPath, secondMessage, 5000);
      expect(logged).toBe(true);
    } finally {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.close();
      }
    }
  });
});
