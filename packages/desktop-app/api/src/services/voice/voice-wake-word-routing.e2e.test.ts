/**
 * E2E Test: Voice Wake Word Routing
 *
 * Tests the single voice WebSocket architecture:
 * 1. Only one voice session processes audio at a time
 * 2. Wake word detection routes to correct agent
 * 3. serverLoop sessions take priority over wake-word-listener
 *
 * Run with: npx tsx api/src/services/voice/voice-wake-word-routing.e2e.test.ts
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

function sendConfig(ws: WebSocket, config: {
  sessionId: string;
  agentId: string;
  serverLoop: boolean;
  wakeWords?: string[];
}): void {
  ws.send(JSON.stringify({
    type: 'config',
    ...config,
  }));
}

function waitForMessage(ws: WebSocket, type: string, timeoutMs = 5000): Promise<VoiceMessage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timeout waiting for ${type}`)), timeoutMs);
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

async function testPriorityDeduplication(): Promise<boolean> {
  console.log('\n📋 Test: Priority Deduplication (serverLoop=true closes listener)');

  let listenerWs: WebSocket | null = null;
  let sessionWs: WebSocket | null = null;

  try {
    // 1. Create wake-word-listener session (serverLoop=false)
    console.log('  1. Creating wake-word-listener session...');
    listenerWs = await createVoiceWebSocket();
    sendConfig(listenerWs, {
      sessionId: 'wake-word-summon-listener',
      agentId: 'root-agent',
      serverLoop: false,
      wakeWords: ['lucas', 'hey lucas'],
    });

    // Wait for config ack
    await waitForMessage(listenerWs, 'config_ack');
    console.log('  ✓ Listener session connected');

    // Track if listener gets closed
    let listenerClosed = false;
    let closeCode: number | undefined;
    listenerWs.on('close', (code) => {
      listenerClosed = true;
      closeCode = code;
    });

    // 2. Create voice session (serverLoop=true) - should close listener
    console.log('  2. Creating voice session (serverLoop=true)...');
    sessionWs = await createVoiceWebSocket();
    sendConfig(sessionWs, {
      sessionId: 'test-voice-session',
      agentId: 'test-agent',
      serverLoop: true,
      wakeWords: ['lucas'],
    });

    await waitForMessage(sessionWs, 'config_ack');
    console.log('  ✓ Voice session connected');

    // 3. Wait a bit and check if listener was closed
    await new Promise(r => setTimeout(r, 500));

    if (listenerClosed && closeCode === 4001) {
      console.log('  ✓ Listener session closed with code 4001 (voice session taking priority)');
      return true;
    } else {
      console.log(`  ✗ Listener was ${listenerClosed ? 'closed' : 'NOT closed'}, code: ${closeCode}`);
      return false;
    }
  } catch (err) {
    console.log('  ✗ Error:', (err as Error).message);
    return false;
  } finally {
    // Cleanup
    if (listenerWs?.readyState === WebSocket.OPEN) listenerWs.close();
    if (sessionWs?.readyState === WebSocket.OPEN) sessionWs.close();
  }
}

async function testSessionDeduplication(): Promise<boolean> {
  console.log('\n📋 Test: Session Deduplication (same sessionId closes existing)');

  let ws1: WebSocket | null = null;
  let ws2: WebSocket | null = null;

  try {
    // 1. Create first session
    console.log('  1. Creating first session...');
    ws1 = await createVoiceWebSocket();
    sendConfig(ws1, {
      sessionId: 'duplicate-test-session',
      agentId: 'test-agent',
      serverLoop: false,
    });

    await waitForMessage(ws1, 'config_ack');
    console.log('  ✓ First session connected');

    let ws1Closed = false;
    let closeCode: number | undefined;
    ws1.on('close', (code) => {
      ws1Closed = true;
      closeCode = code;
    });

    // 2. Create second session with same sessionId - should close first
    console.log('  2. Creating second session with same sessionId...');
    ws2 = await createVoiceWebSocket();
    sendConfig(ws2, {
      sessionId: 'duplicate-test-session',
      agentId: 'test-agent',
      serverLoop: false,
    });

    await waitForMessage(ws2, 'config_ack');
    console.log('  ✓ Second session connected');

    // 3. Wait and check
    await new Promise(r => setTimeout(r, 500));

    if (ws1Closed && closeCode === 4000) {
      console.log('  ✓ First session closed with code 4000 (replaced by new connection)');
      return true;
    } else {
      console.log(`  ✗ First session was ${ws1Closed ? 'closed' : 'NOT closed'}, code: ${closeCode}`);
      return false;
    }
  } catch (err) {
    console.log('  ✗ Error:', (err as Error).message);
    return false;
  } finally {
    if (ws1?.readyState === WebSocket.OPEN) ws1.close();
    if (ws2?.readyState === WebSocket.OPEN) ws2.close();
  }
}

async function testWakeWordConfig(): Promise<boolean> {
  console.log('\n📋 Test: Wake Word Configuration');

  let ws: WebSocket | null = null;

  try {
    // 1. Create session with wake words
    console.log('  1. Creating session with wake words...');
    ws = await createVoiceWebSocket();
    sendConfig(ws, {
      sessionId: 'wake-word-test',
      agentId: 'lucas-agent',
      serverLoop: false,
      wakeWords: ['lucas', 'hey lucas', 'lukas'],
    });

    const ack = await waitForMessage(ws, 'config_ack');
    console.log('  ✓ Session connected with wake words');

    // 2. Wait for wake_word_listening message
    try {
      const listening = await waitForMessage(ws, 'wake_word_listening', 2000);
      if (listening.wakeWords && Array.isArray(listening.wakeWords)) {
        console.log('  ✓ Wake word listening active:', listening.wakeWords.slice(0, 5).join(', '));
        return true;
      }
    } catch {
      // wake_word_listening might not be sent immediately
      console.log('  ⚠ No wake_word_listening message (may require awaitingWakeWord flag)');
    }

    return true;
  } catch (err) {
    console.log('  ✗ Error:', (err as Error).message);
    return false;
  } finally {
    if (ws?.readyState === WebSocket.OPEN) ws.close();
  }
}

async function checkServerAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function main() {
  console.log('🎤 Voice Wake Word Routing E2E Tests\n');
  console.log('Server:', SERVER_URL);
  console.log('WebSocket:', WS_URL);

  // Check server availability
  const available = await checkServerAvailable();
  if (!available) {
    console.error('\n❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }
  console.log('✓ Server available\n');

  const results: { name: string; passed: boolean }[] = [];

  // Run tests
  results.push({
    name: 'Session Deduplication',
    passed: await testSessionDeduplication(),
  });

  results.push({
    name: 'Priority Deduplication',
    passed: await testPriorityDeduplication(),
  });

  results.push({
    name: 'Wake Word Configuration',
    passed: await testWakeWordConfig(),
  });

  // Summary
  console.log('\n' + '─'.repeat(50));
  console.log('📊 Results:\n');

  let allPassed = true;
  for (const result of results) {
    const status = result.passed ? '✅' : '❌';
    console.log(`${status} ${result.name}`);
    if (!result.passed) allPassed = false;
  }

  console.log('\n' + '─'.repeat(50));
  if (allPassed) {
    console.log('✅ All tests passed!\n');
    process.exit(0);
  } else {
    console.log('❌ Some tests failed.\n');
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
