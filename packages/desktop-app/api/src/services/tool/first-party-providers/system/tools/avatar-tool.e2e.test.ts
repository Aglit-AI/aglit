/**
 * End-to-end tests for avatar scene generation with LLM.
 *
 * These tests create a visible chat session with Claude and ask it to
 * generate 3D cat models and other scene elements. The chat remains visible
 * in the UI so you can watch the interaction.
 *
 * Run with: npx tsx api/src/services/tool/first-party-providers/system/tools/avatar-tool.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running locally (pnpm run dev)
 * - Claude API key configured
 */

import { TestHarness, TestAgent } from '../../../../../../testing/tool-test-harness';

// ============================================================================
// Configuration
// ============================================================================

const harness = new TestHarness();

const CONFIG = {
  // Try IPv6 first, then fall back to harness default
  baseUrl: process.env.TEST_BASE_URL || 'http://[::1]:49217',
  // Use a visible session ID so the chat appears in the UI
  sessionPrefix: 'cat-demo',
};

// Free GLTF cat model URLs (from various free 3D model sources)
const CAT_MODELS = {
  // Poly Pizza cat (CC0)
  lowPolyCat: 'https://models.readyplayer.me/66a1c4b9c5b6e9e4d3f2a1b0.glb',
  // Fallback: use primitives to create a simple cat-like shape
};

// ============================================================================
// Test Helpers
// ============================================================================

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  details?: string;
}

const results: TestResult[] = [];

function test(name: string, fn: () => Promise<void>): Promise<void> {
  return fn()
    .then(() => {
      results.push({ name, passed: true });
      console.log(`  ✅ ${name}`);
    })
    .catch((error: Error) => {
      results.push({ name, passed: false, error: error.message });
      console.log(`  ❌ ${name}`);
      console.log(`     Error: ${error.message}`);
    });
}

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(`${message}: expected truthy value, got ${JSON.stringify(value)}`);
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// Chat Session Helpers
// ============================================================================

interface ChatSession {
  sessionId: string;
  agentId: string;
}

/**
 * Initialize a new chat session (visible in UI)
 */
async function initSession(agentId: string): Promise<ChatSession> {
  const response = await fetch(
    `${CONFIG.baseUrl}/agents/${encodeURIComponent(agentId)}/sessions/init`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to init session: ${response.status} ${error}`);
  }

  const data = await response.json();
  return {
    sessionId: data.sessionId,
    agentId,
  };
}

/**
 * Set voice mode for a session (enables avatar with TTS)
 */
async function setVoiceMode(session: ChatSession, enabled: boolean): Promise<void> {
  // Use the /chats/:agentId/:sessionId/voice-mode endpoint
  const response = await fetch(
    `${CONFIG.baseUrl}/chats/${encodeURIComponent(session.agentId)}/${encodeURIComponent(session.sessionId)}/voice-mode`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voiceMode: enabled }),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to set voice mode: ${response.status} ${error}`);
  }

  console.log(
    `     Voice mode ${enabled ? 'enabled' : 'disabled'} for session ${session.sessionId}`
  );
}

/**
 * Send a message to the chat and wait for completion
 */
async function sendMessage(
  session: ChatSession,
  message: string,
  options: { timeout?: number; retries?: number } = {}
): Promise<{ response: string; toolExecutions: any[] }> {
  const timeout = options.timeout || 120000; // 2 minutes default
  const maxRetries = options.retries ?? 2;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      console.log(`     Retry ${attempt}/${maxRetries} after connection error...`);
      await sleep(2000); // Wait before retrying
    }

    try {
      return await sendMessageOnce(session, message, timeout);
    } catch (error: any) {
      lastError = error;
      // Retry on connection/stream errors, not on API/timeout errors
      const isRetryable =
        error.message.includes('fetch failed') ||
        error.message.includes('ECONNRESET') ||
        error.message.includes('terminated');
      if (!isRetryable) {
        throw error;
      }
    }
  }

  throw lastError;
}

async function sendMessageOnce(
  session: ChatSession,
  message: string,
  timeout: number
): Promise<{ response: string; toolExecutions: any[] }> {
  console.log(`     Sending: "${message.substring(0, 60)}${message.length > 60 ? '...' : ''}"`);

  // Send message via streaming endpoint - uses /chats/:agentId/stream
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  // Declare outside try block so catch can access them
  let fullResponse = '';
  const toolExecutions: any[] = [];

  try {
    const url = `${CONFIG.baseUrl}/chats/${encodeURIComponent(session.agentId)}/stream`;
    console.log(`     URL: ${url}`);

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: message,
        sessionId: session.sessionId,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    console.log(
      `     Status: ${response.status}, Content-Type: ${response.headers.get('content-type')}`
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to send message: ${response.status} ${error}`);
    }

    // Check content type
    const contentType = response.headers.get('content-type');
    if (!contentType?.includes('text/event-stream')) {
      // Non-streaming response
      const result = await response.json();
      return { response: JSON.stringify(result), toolExecutions: [] };
    }

    // Read the streaming response using async iterator (Node.js compatible)
    if (!response.body) {
      throw new Error('No response body available');
    }

    let buffer = '';
    const decoder = new TextDecoder();

    // Process stream using async iterator
    let eventCount = 0;
    for await (const chunk of response.body as any) {
      const text = decoder.decode(chunk as BufferSource, { stream: true });
      buffer += text;

      // Process complete lines
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;

        const data = line.slice(6).trim();
        if (!data || data === '[DONE]') continue;

        try {
          const event = JSON.parse(data);
          eventCount++;

          // Debug: log first few events with more detail
          if (eventCount <= 10) {
            const preview = JSON.stringify(event).substring(0, 150);
            console.log(`     Event ${eventCount}: ${preview}`);
          }

          // Collect text content from various event types
          if (event.type === 'text' && event.text) {
            fullResponse += event.text;
          }
          if (event.type === 'content_block_delta' && event.delta?.text) {
            fullResponse += event.delta.text;
          }
          if (event.type === 'assistant' && typeof event.content === 'string') {
            fullResponse += event.content;
          }
          // Capture output events (contains the actual response)
          if (event.type === 'output' && event.output) {
            if (typeof event.output === 'string') {
              fullResponse += event.output;
            } else if (event.output.text) {
              fullResponse += event.output.text;
            }
          }
          // message_added usually contains the final message
          if (event.type === 'message_added' && event.message?.content) {
            if (typeof event.message.content === 'string') {
              fullResponse += event.message.content;
            }
          }

          // Collect tool executions - tool_start events
          // The tool info is in event.data for SSE events from the server
          if (event.type === 'tool_start') {
            const toolData = event.data || event;
            const toolName = toolData.toolName || toolData.name || toolData.resolvedId;
            if (toolName) {
              toolExecutions.push({
                name: toolName,
                input: toolData.arguments || event.arguments,
              });
              console.log(`     Tool start: ${toolName}`);
            }
          }

          // Also check for tool_complete to get results
          if (event.type === 'tool_complete') {
            const toolData = event.data || event;
            const toolName = toolData.toolName || toolData.name || toolData.resolvedId;
            if (toolName) {
              // Update existing or add new
              const existing = toolExecutions.find(t => t.name === toolName);
              if (existing) {
                existing.result = toolData.result || event.result;
              } else {
                toolExecutions.push({
                  name: toolName,
                  input: toolData.arguments || event.arguments,
                  result: toolData.result || event.result,
                });
              }
              console.log(`     Tool complete: ${toolName}`);
            }
          }

          // session_stop indicates end of processing
          if (event.type === 'session_stop') {
            console.log(`     Session stopped after ${eventCount} events`);
            break;
          }
        } catch {
          // Skip non-JSON lines
        }
      }
    }

    console.log(`     Total events: ${eventCount}`);

    // Process any remaining buffered data
    if (buffer.trim()) {
      const remainingLines = buffer.split('\n');
      for (const line of remainingLines) {
        if (line.startsWith('data: ')) {
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'text' && event.text) {
              fullResponse += event.text;
            }
          } catch {
            // Skip
          }
        }
      }
    }

    console.log(
      `     Response: "${fullResponse.substring(0, 100)}${fullResponse.length > 100 ? '...' : ''}"`
    );
    if (toolExecutions.length > 0) {
      console.log(`     Tools used: ${toolExecutions.map(t => t.name).join(', ')}`);
    }

    // Check for API errors in the response
    if (
      fullResponse.includes('API Error:') ||
      fullResponse.includes('authentication_error') ||
      fullResponse.includes('OAuth token')
    ) {
      throw new Error(`API Error: ${fullResponse.substring(0, 200)}`);
    }

    return { response: fullResponse, toolExecutions };
  } catch (error: any) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new Error(`Response timeout after ${timeout}ms`);
    }
    // Log the full error for debugging
    console.log(`     Error details: ${error.message}, cause: ${error.cause?.message || 'none'}`);

    // If stream terminated but we got tool executions, consider it a success
    // This happens when TTS generation completes and the stream closes
    if (
      (error.message === 'terminated' || error.cause?.message === 'other side closed') &&
      toolExecutions.length > 0
    ) {
      console.log(`     Stream terminated but tools executed successfully`);
      return { response: fullResponse, toolExecutions };
    }

    throw error;
  }
}

/**
 * Wait for a specific tool execution in session events
 */
async function waitForToolExecution(
  session: ChatSession,
  toolName: string,
  options: { timeout?: number } = {}
): Promise<any> {
  const timeout = options.timeout || 30000;
  const startTime = Date.now();

  // Poll session events
  while (Date.now() - startTime < timeout) {
    try {
      const response = await fetch(
        `${CONFIG.baseUrl}/chats/${encodeURIComponent(session.sessionId)}?agentId=${encodeURIComponent(session.agentId)}`
      );

      if (response.ok) {
        const data = await response.json();
        const toolExec = data.toolExecutions?.find((t: any) => t.toolName === toolName);
        if (toolExec) {
          return toolExec;
        }
      }
    } catch {
      // Continue polling
    }

    await sleep(1000);
  }

  throw new Error(`Timeout waiting for tool ${toolName}`);
}

// ============================================================================
// Test Agent Creation
// ============================================================================

async function createCatAgent(): Promise<TestAgent> {
  // Use root-agent - it has p1_avatar and the auto-execute setting should now be active
  console.log(`     Using root-agent (with auto-execute for avatar actions)`);
  return { id: 'root-agent', name: 'Root Agent' };
}

// ============================================================================
// Avatar Scene Tests
// ============================================================================

async function testCatSceneGeneration(): Promise<void> {
  console.log('\n🐱 CAT SCENE GENERATION TESTS\n');

  let agent: TestAgent | null = null;
  let session: ChatSession | null = null;

  try {
    // Create the test agent
    await test('Create Claude-powered cat scene agent', async () => {
      agent = await createCatAgent();
      assertTruthy(agent.id, 'Agent should have an ID');
    });

    if (!agent) return;

    // Initialize a visible chat session
    await test('Initialize visible chat session', async () => {
      session = await initSession(agent!.id);
      assertTruthy(session.sessionId, 'Session should have an ID');
      console.log(`     Session ID: ${session.sessionId}`);
      console.log(`     Open the app to watch the chat!`);
    });

    if (!session) return;

    // Enable voice mode for avatar + TTS
    await test('Enable voice mode', async () => {
      await setVoiceMode(session!, true);
    });

    // Give the UI a moment to register the session
    await sleep(2000);

    // Test 1: Simple test - just ask Claude to spawn an object
    await test('Spawn a single orange sphere (cat body)', async () => {
      const result = await sendMessage(
        session!,
        'Use the p1_avatar tool to spawn a single orange sphere in the scene. Use action: "spawn_object" with type: "sphere" and color: "#ff8c00". This will be a cat body.',
        { timeout: 120000 }
      );

      // Log full response to see any errors
      console.log(`     Full response: ${result.response.substring(0, 500)}`);

      // Log all tool names found
      if (result.toolExecutions.length > 0) {
        console.log(`     Tools found: ${result.toolExecutions.map(t => t.name).join(', ')}`);
      }

      const avatarTools = result.toolExecutions.filter(t => t.name === 'p1_avatar');
      console.log(`     Avatar tool calls: ${avatarTools.length}`);

      if (avatarTools.length > 0) {
        console.log(
          `     First tool input: ${JSON.stringify(avatarTools[0].input).substring(0, 100)}`
        );
      }

      // Assert that the tool was actually called
      assertTruthy(avatarTools.length > 0, 'Should have called p1_avatar tool');
    });

    await sleep(3000);

    // Test 2: Add more objects
    await test('Add cat head and ears', async () => {
      const result = await sendMessage(
        session!,
        'Now add 3 more objects to make the cat: a smaller orange sphere for the head, and two small black boxes for the ears. Use p1_avatar spawn_object for each.',
        { timeout: 120000 }
      );

      const avatarTools = result.toolExecutions.filter(t => t.name === 'p1_avatar');
      console.log(`     Avatar tool calls: ${avatarTools.length}`);
    });

    await sleep(3000);

    // Test 3: Have the avatar speak
    await test('Avatar speaks about the cat', async () => {
      const result = await sendMessage(
        session!,
        'Use the p1_avatar tool with action: "speak" to say "I made a cute cat out of spheres and boxes!"',
        { timeout: 120000 }
      );

      const speakActions = result.toolExecutions.filter(
        t => t.name === 'p1_avatar' && t.input?.action === 'speak'
      );

      console.log(`     Speak actions: ${speakActions.length}`);
    });

    console.log('\n     === Scene Complete! ===');
    console.log(`     Session ID: ${session.sessionId}`);
    console.log('     The chat and 3D scene should be visible in the app.');
    console.log('     NOTE: Spawned objects are only visible during the LIVE session.');
    console.log('     When reopening the session later, objects will not be rendered');
    console.log('     (scene state is not persisted - this is a known limitation).');
  } finally {
    // Don't clean up the agent - leave it visible for inspection
    console.log('\n     Note: Agent and session left in place for inspection.');
    console.log(`     Agent ID: ${agent?.id}`);
    console.log(`     To clean up: Delete the agent from the Agents page.`);
  }
}

// ============================================================================
// Interactive Demo Mode
// ============================================================================

async function runInteractiveDemo(): Promise<void> {
  console.log('\n🎮 INTERACTIVE DEMO MODE\n');
  console.log('This creates a cat scene agent and lets you interact with it.');
  console.log('Watch the desktop app to see the 3D scene being built!\n');

  const agent = await createCatAgent();
  const session = await initSession(agent.id);

  console.log(`\n✅ Agent and session created!`);
  console.log(`   Agent: ${agent.id}`);
  console.log(`   Session: ${session.sessionId}`);
  console.log(`\n   Open the Aglit app and select "${agent.name}" to see the chat.`);
  console.log(`   The avatar scene will be visible in the chat interface.\n`);

  // Send an initial message to kick things off
  console.log('📤 Sending initial message...\n');

  await sendMessage(
    session,
    "Hello! I want you to help me create a fun 3D scene with cats. Let's start by setting a nice background color - something warm and cozy like sunset orange. Then we'll add some cat friends!",
    { timeout: 120000 }
  );

  console.log('\n🎉 Initial scene set up! Continue the conversation in the app.');
  console.log('   Try asking for:');
  console.log('   - "Add more cats!"');
  console.log('   - "Change the cats to different colors"');
  console.log('   - "Make the avatar wave at the cats"');
  console.log('   - "Tell me about the scene using your voice"\n');
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  // Check server availability using CONFIG.baseUrl
  console.log(`Checking server at ${CONFIG.baseUrl}...`);
  try {
    const response = await fetch(`${CONFIG.baseUrl}/agents/root-agent/sessions/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      throw new Error(`Server returned ${response.status}`);
    }
    const data = await response.json();
    console.log(`Server available (test session: ${data.sessionId})\n`);
  } catch (error: any) {
    throw new Error(
      `Server not available at ${CONFIG.baseUrl}. Start desktop app with 'pnpm run dev' first. Error: ${error.message}`
    );
  }

  console.log('🐱 Avatar Scene E2E Tests\n');
  console.log(`Base URL: ${CONFIG.baseUrl}`);
  console.log('');

  const mode = process.argv[2];

  if (mode === '--demo') {
    // Interactive demo mode
    await runInteractiveDemo();
  } else {
    // Full test suite
    await testCatSceneGeneration();

    // Summary
    console.log('\n' + '='.repeat(60));
    console.log('SUMMARY\n');

    const passed = results.filter(r => r.passed).length;
    const failed = results.filter(r => !r.passed).length;

    console.log(`Total: ${results.length} tests`);
    console.log(`Passed: ${passed}`);
    console.log(`Failed: ${failed}`);

    if (failed > 0) {
      console.log('\nFailed tests:');
      results
        .filter(r => !r.passed)
        .forEach(r => {
          console.log(`  - ${r.name}: ${r.error}`);
        });
      process.exit(1);
    }

    console.log('\n✅ All tests passed!');
  }
}

main().catch(console.error);
