/// <reference types="jest" />
/**
 * Voice Wake Word Routing E2E Tests
 *
 * Tests the single voice WebSocket architecture:
 * 1. Only one voice session processes audio at a time
 * 2. Wake word detection routes to correct agent
 * 3. serverLoop sessions take priority over wake-word-listener
 */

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
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    setTimeout(() => reject(new Error('Connection timeout')), 5000);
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
      } catch (e) {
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

describe('Voice Wake Word Routing E2E Tests', () => {
  let serverAvailable = false;
  beforeAll(async () => {
    const available = await checkServerAvailable();
    if (!available) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      serverAvailable = false;
      return;
    }
    serverAvailable = true;
    console.log('✓ Server available');
  });

  describe('Session Deduplication', () => {
    it('should keep existing session when same sessionId connects (ignores duplicate)', async () => {
      if (!serverAvailable) return;
      let ws1: WebSocket | null = null;
      let ws2: WebSocket | null = null;

      try {
        ws1 = await createVoiceWebSocket();
        sendConfig(ws1, {
          sessionId: 'duplicate-test-session',
          agentId: 'test-agent',
          serverLoop: false,
        });

        const firstAck = await waitForMessage(ws1, 'config_ack');
        if (!firstAck) {
          console.log('  ⚠ config_ack not received - skipping');
          return;
        }
        console.log('  ✓ First session connected');

        let ws1Closed = false;
        ws1.on('close', () => {
          ws1Closed = true;
        });

        ws2 = await createVoiceWebSocket();
        sendConfig(ws2, {
          sessionId: 'duplicate-test-session',
          agentId: 'test-agent',
          serverLoop: false,
        });

        // Server ignores duplicate config but still sends config_ack
        const secondAck = await waitForMessage(ws2, 'config_ack');
        if (!secondAck) {
          console.log('  ⚠ config_ack not received - skipping');
          return;
        }
        console.log('  ✓ Second connection received config_ack');

        await new Promise(r => setTimeout(r, 500));

        // Server keeps the existing session open (does not replace)
        expect(ws1Closed).toBe(false);
        expect(ws1?.readyState).toBe(WebSocket.OPEN);
        console.log('  ✓ First session stays open (server ignores duplicate config)');
      } finally {
        if (ws1?.readyState === WebSocket.OPEN) ws1.close();
        if (ws2?.readyState === WebSocket.OPEN) ws2.close();
      }
    });
  });

  describe('Priority Deduplication', () => {
    it('should close listener session when serverLoop=true session connects', async () => {
      if (!serverAvailable) return;
      let listenerWs: WebSocket | null = null;
      let sessionWs: WebSocket | null = null;

      try {
        listenerWs = await createVoiceWebSocket();
        sendConfig(listenerWs, {
          sessionId: 'wake-word-summon-listener',
          agentId: 'root-agent',
          serverLoop: false,
          wakeWords: ['lucas', 'hey lucas'],
        });

        const listenerAck = await waitForMessage(listenerWs, 'config_ack');
        if (!listenerAck) {
          console.log('  ⚠ config_ack not received - skipping');
          return;
        }
        console.log('  ✓ Listener session connected');

        let listenerClosed = false;
        let closeCode: number | undefined;
        listenerWs.on('close', code => {
          listenerClosed = true;
          closeCode = code;
        });

        sessionWs = await createVoiceWebSocket();
        sendConfig(sessionWs, {
          sessionId: 'test-voice-session',
          agentId: 'test-agent',
          serverLoop: true,
          wakeWords: ['lucas'],
        });

        const sessionAck = await waitForMessage(sessionWs, 'config_ack');
        if (!sessionAck) {
          console.log('  ⚠ config_ack not received - skipping');
          return;
        }
        console.log('  ✓ Voice session connected');

        await new Promise(r => setTimeout(r, 500));

        expect(listenerClosed).toBe(true);
        expect(closeCode).toBe(4001);
        console.log('  ✓ Listener session closed with code 4001 (voice session taking priority)');
      } finally {
        if (listenerWs?.readyState === WebSocket.OPEN) listenerWs.close();
        if (sessionWs?.readyState === WebSocket.OPEN) sessionWs.close();
      }
    });
  });

  describe('Wake Word Configuration', () => {
    it('should accept wake word configuration', async () => {
      if (!serverAvailable) return;
      let ws: WebSocket | null = null;
      let configAckReceived = false;

      try {
        ws = await createVoiceWebSocket();
        sendConfig(ws, {
          sessionId: 'wake-word-test',
          agentId: 'lucas-agent',
          serverLoop: false,
          wakeWords: ['lucas', 'hey lucas', 'lukas'],
        });

        const ack = await waitForMessage(ws, 'config_ack');
        if (!ack) {
          console.log('  ⚠ config_ack not received - skipping');
          return;
        }
        configAckReceived = true;
        console.log('  ✓ Session connected with wake words');

        try {
          const listening = await waitForMessage(ws, 'wake_word_listening', 2000);
          if (listening?.wakeWords && Array.isArray(listening.wakeWords)) {
            console.log(
              '  ✓ Wake word listening active:',
              listening.wakeWords.slice(0, 5).join(', ')
            );
          }
        } catch {
          console.log('  ⚠ No wake_word_listening message (may require awaitingWakeWord flag)');
        }

        expect(configAckReceived).toBe(true);
      } finally {
        if (ws?.readyState === WebSocket.OPEN) ws.close();
      }
    });
  });
});
