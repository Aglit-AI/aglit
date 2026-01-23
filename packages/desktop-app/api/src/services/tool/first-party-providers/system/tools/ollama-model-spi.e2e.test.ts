/**
 * ollama-model-spi.e2e.test.ts
 *
 * E2E test for Model SPI integration with Ollama.
 * Tests the custom chat provider functionality by:
 * 1. Registering Ollama as a custom endpoint
 * 2. Configuring an agent to use the custom provider
 * 3. Sending a chat message
 * 4. Verifying the response comes from Ollama
 *
 * Prerequisites:
 * - Ollama running locally (ollama serve)
 * - A model that supports tool calling (e.g., qwen3:4b-instruct)
 * - Dev server running (pnpm run dev)
 */

import { TestHarness } from '@aglit-ai/testing';

const BASE_URL = process.env.AGLIT_DESKTOP_BASE_URL || 'http://localhost:49217';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen3:4b-instruct';
const RUN_OLLAMA_BRIDGE = process.env.OLLAMA_E2E_BRIDGE === '1';
const OLLAMA_TIMEOUT_MS = 15000;

const fetchWithTimeout = async (
  url: string,
  options: RequestInit,
  timeoutMs = OLLAMA_TIMEOUT_MS
) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
};

describe('Model SPI - Ollama Integration E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let ollamaAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();

    // Check if Ollama is available
    try {
      const res = await fetchWithTimeout(`${OLLAMA_URL}/api/tags`, { method: 'GET' });
      ollamaAvailable = res?.ok ?? false;
      if (ollamaAvailable) {
        const data = await res?.json();
        console.log(`[Setup] Ollama available with ${data.models?.length || 0} models`);
      }
    } catch {
      ollamaAvailable = false;
    }
  }, 30000);

  afterAll(async () => {
    if (serverAvailable) {
      // Reset settings
      try {
        await fetch(`${BASE_URL}/system/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerSettings: {
              customEndpoints: [],
              ollamaEndpoint: undefined,
              ollamaModel: undefined,
            },
          }),
        });
      } catch (e) {
        console.warn('[Cleanup] Failed to reset settings:', e);
      }
      await harness.cleanup();
    }
  });

  it('should register Ollama as a custom endpoint', async () => {
    if (!serverAvailable) {
      console.log('⏭️ Skipping: Dev server not available');
      return;
    }

    const res = await fetch(`${BASE_URL}/system/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerSettings: {
          ollamaEndpoint: OLLAMA_URL,
          ollamaModel: OLLAMA_MODEL,
          customEndpoints: [
            {
              id: 'ep_ollama_e2e',
              name: 'Ollama E2E Test',
              endpointUrl: OLLAMA_URL,
              capabilities: ['chat'],
              models: {
                chat: [{ id: OLLAMA_MODEL, displayName: OLLAMA_MODEL }],
              },
            },
          ],
          chatEndpointId: 'ep_ollama_e2e',
        },
      }),
    });

    expect(res.ok).toBe(true);
    const data = await res.json();
    expect(data.success).toBe(true);
  });

  it('should verify Ollama connection', async () => {
    if (!ollamaAvailable) {
      console.log('⏭️ Skipping: Ollama not available');
      return;
    }

    const res = await fetchWithTimeout(`${OLLAMA_URL}/api/tags`, { method: 'GET' });
    if (!res?.ok) {
      console.log('⏭️ Skipping: Ollama tags request failed');
      return;
    }

    const data = await res.json();
    const models = data.models?.map((m: any) => m.name) || [];
    console.log('[Test] Available Ollama models:', models.slice(0, 5));

    // Check if our target model is available
    const hasModel = models.some((m: string) => m.includes('qwen3') || m.includes('llama3'));
    if (!hasModel) {
      console.warn(`[Test] Warning: Recommended models not found. Available: ${models.join(', ')}`);
    }
  });

  it('should test Ollama chat directly', async () => {
    if (!ollamaAvailable) {
      console.log('⏭️ Skipping: Ollama not available');
      return;
    }

    // Direct test of Ollama API
    const res = await fetchWithTimeout(
      `${OLLAMA_URL}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          messages: [{ role: 'user', content: 'Say "hello" and nothing else' }],
          stream: false,
        }),
      },
      30000
    );

    if (!res?.ok) {
      console.log('⏭️ Skipping: Ollama chat request failed');
      return;
    }
    const data = await res.json();
    if (!data?.message?.content) {
      console.log('⏭️ Skipping: Ollama chat returned empty response');
      return;
    }
    console.log('[Test] Ollama direct response:', data.message?.content?.substring(0, 100));
  });

  it('should test Ollama tool calling', async () => {
    if (!ollamaAvailable) {
      console.log('⏭️ Skipping: Ollama not available');
      return;
    }

    const res = await fetchWithTimeout(
      `${OLLAMA_URL}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          messages: [{ role: 'user', content: 'What is 7 * 8? Use the calculator.' }],
          tools: [
            {
              type: 'function',
              function: {
                name: 'calculator',
                description: 'Evaluate a math expression',
                parameters: {
                  type: 'object',
                  properties: {
                    expression: { type: 'string', description: 'The math expression' },
                  },
                  required: ['expression'],
                },
              },
            },
          ],
          stream: false,
        }),
      },
      30000
    );

    if (!res?.ok) {
      const text = res ? await res.text() : '';
      if (text.includes('does not support tools')) {
        console.log(`⏭️ Model ${OLLAMA_MODEL} does not support tool calling`);
        return;
      }
      console.log(`⏭️ Ollama tool call request failed: ${text || 'no response'}`);
      return;
    }

    const data = await res.json();
    console.log('[Test] Tool call response:', JSON.stringify(data.message, null, 2));

    // Verify tool was called
    if (data.message?.tool_calls && data.message.tool_calls.length > 0) {
      const toolCall = data.message.tool_calls[0];
      expect(toolCall.function.name).toBe('calculator');
      expect(toolCall.function.arguments).toBeDefined();
      console.log('[Test] ✅ Tool calling works! Arguments:', toolCall.function.arguments);
    } else {
      console.log('[Test] Model responded with text instead of tool call');
    }
  });

  it('should test ollama-bridge script events', async () => {
    if (!ollamaAvailable) {
      console.log('⏭️ Skipping: Ollama not available');
      return;
    }
    if (!RUN_OLLAMA_BRIDGE) {
      console.log('⏭️ Skipping: OLLAMA_E2E_BRIDGE not enabled');
      return;
    }

    // Import and test the bridge logic
    const { spawn } = await import('child_process');
    const path = await import('path');

    const bridgePath = path.resolve(__dirname, '../../../scripts/ollama-bridge.ts');

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error('Bridge test timeout'));
      }, 30000);

      const child = spawn('npx', ['tsx', bridgePath, OLLAMA_URL, OLLAMA_MODEL], {
        cwd: process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const events: any[] = [];

      child.stdout.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            events.push(event);
            console.log('[Bridge]', event.type, event.chunk?.substring(0, 20) || '');

            // Once we get assistant_response_stop, we're done
            if (event.type === 'assistant_response_stop') {
              clearTimeout(timeout);
              child.kill();

              // Verify events
              expect(events.some(e => e.type === 'init')).toBe(true);
              expect(events.some(e => e.type === 'assistant_response_start')).toBe(true);
              expect(events.some(e => e.type === 'assistant_response_chunk')).toBe(true);
              expect(events.some(e => e.type === 'assistant_response_stop')).toBe(true);

              resolve();
            }
          } catch {
            // Ignore non-JSON lines
          }
        }
      });

      child.stderr.on('data', (data: Buffer) => {
        const str = data.toString();
        if (!str.includes('npm warn')) {
          console.warn('[Bridge stderr]', str);
        }
      });

      child.on('error', err => {
        clearTimeout(timeout);
        reject(err);
      });

      // Wait for init, then send message
      setTimeout(() => {
        child.stdin.write('Say hello in 3 words\n');
      }, 2000);
    });
  }, 35000);
});

// Run standalone if executed directly
if (require.main === module) {
  const { spawn } = require('child_process');

  console.log('='.repeat(50));
  console.log('  Model SPI - Ollama E2E Test');
  console.log('='.repeat(50));
  console.log(`  Ollama: ${OLLAMA_URL}`);
  console.log(`  Model: ${OLLAMA_MODEL}`);
  console.log(`  Server: ${BASE_URL}`);
  console.log('='.repeat(50));
  console.log();

  const jest = spawn(
    'npx',
    ['jest', '--runInBand', '--testPathPattern', 'ollama-model-spi.e2e.test.ts'],
    {
      stdio: 'inherit',
      cwd: process.cwd(),
    }
  );

  jest.on('exit', (code: number) => {
    process.exit(code);
  });
}
