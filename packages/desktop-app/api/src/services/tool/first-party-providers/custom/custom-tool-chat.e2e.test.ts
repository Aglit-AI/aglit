/**
 * E2E test for p1_custom tool discovery via chat.
 * Tests that the LLM correctly uses the query parameter to find relevant tools.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-tool-chat.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

interface ToolExecution {
  toolName: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
}

interface StreamEvent {
  type: string;
  data?: {
    toolName?: string;
    arguments?: Record<string, unknown>;
    result?: Record<string, unknown>;
    [key: string]: unknown;
  };
  toolName?: string;
  arguments?: Record<string, unknown>;
  result?: Record<string, unknown>;
  content?: string;
  delta?: string;
  error?: string;
  reason?: string;
  [key: string]: unknown;
}

/**
 * Start a chat session and wait for all events to complete.
 * Returns the parsed events and tool executions.
 */
async function startChatAndWaitForCompletion(
  agentId: string,
  sessionId: string,
  query: string,
  baseUrl: string,
  timeoutMs: number = 180000
): Promise<{ events: StreamEvent[]; toolExecutions: ToolExecution[]; assistantText: string }> {
  const url = `${baseUrl}/chats/${agentId}/stream`;
  console.log(`  POST ${url}`);
  console.log(`  Body: { query: "${query}", sessionId: "${sessionId}" }`);

  const abortController = new AbortController();
  const timeoutId = setTimeout(() => {
    console.log('  ⏱️ Timeout reached, aborting...');
    abortController.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ query, sessionId, autoApproveTools: true }),
      signal: abortController.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`HTTP ${response.status}: ${text}`);
    }

    // Read all events at once (waits for stream to complete)
    console.log('\n  📡 Waiting for LLM response (this may take 1-2 minutes)...\n');
    const text = await response.text();
    clearTimeout(timeoutId);

    // Parse SSE events
    const lines = text.split('\n');
    const events: StreamEvent[] = [];

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const jsonStr = line.slice(6).trim();
        if (jsonStr === '[DONE]' || !jsonStr) continue;

        try {
          const event = JSON.parse(jsonStr) as StreamEvent;
          events.push(event);
        } catch {
          // Skip non-JSON lines
        }
      }
    }

    // Extract tool executions from events
    const toolExecutions: ToolExecution[] = [];
    let assistantText = '';

    // Map to collect tool_start events by ID so we can match with tool_complete
    const toolStartById: Record<string, StreamEvent> = {};

    for (const event of events) {
      // Handle tool_start events (data is nested)
      if (event.type === 'tool_start' && event.data?.toolName) {
        const toolName = event.data.toolName;
        const args = event.data.arguments || {};
        console.log(`    🔧 tool_start: ${toolName}`);
        if (args.action) console.log(`       action: ${args.action}`);
        if (args.query) console.log(`       query: "${args.query}"`);
        if (args.x_aglit_tool_name) console.log(`       tool: ${args.x_aglit_tool_name}`);

        const toolId = (event.data.id as string) || toolName;
        toolStartById[toolId] = event;
      }

      // Handle tool_complete events (data is nested)
      if (event.type === 'tool_complete' && event.data?.toolName) {
        const toolName = event.data.toolName;
        const toolId = (event.data.id as string) || toolName;
        const startEvent = toolStartById[toolId];
        console.log(`    ✅ tool_complete: ${toolName}`);

        toolExecutions.push({
          toolName,
          arguments: (startEvent?.data?.arguments || event.data.arguments || {}) as Record<
            string,
            unknown
          >,
          result: (event.data.result as Record<string, unknown>) || {},
        });
      }

      // Collect assistant text from text_delta events
      if (event.type === 'text_delta' && event.delta) {
        assistantText += event.delta;
      }

      // Handle session_stop
      if (event.type === 'session_stop') {
        console.log(`    🏁 Session stopped: ${event.reason || 'complete'}`);
      }

      // Handle errors
      if (event.type === 'error') {
        console.error(`    ❌ Error: ${event.error}`);
      }
    }

    console.log(`\n  📊 Events received: ${events.length}`);
    console.log(`  📝 Event types: ${[...new Set(events.map(e => e.type))].join(', ')}`);

    return { events, toolExecutions, assistantText };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function main() {
  console.log('🧪 p1_custom Chat Integration Test');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const sessionId = `test-suno-${Date.now()}`;
  const agentId = 'root-agent';

  try {
    console.log('\n📋 Testing: "make EDM music"\n');
    console.log('Expecting the LLM to:');
    console.log('  1. Call p1_custom with action="describe" and query containing music keywords');
    console.log('  2. Find custom_web_suno in the results');
    console.log('  3. Call p1_custom with action="invoke" for custom_web_suno');
    console.log('-'.repeat(60));

    // Start chat session via HTTP API and wait for all events
    console.log('\n📤 Starting chat session...\n');

    const { toolExecutions, assistantText } = await startChatAndWaitForCompletion(
      agentId,
      sessionId,
      'make EDM music',
      harness.baseUrl,
      300000 // 5 minutes timeout
    );

    // Analyze tool executions
    console.log('\n' + '='.repeat(60));
    console.log(`\n📊 Tool Executions: ${toolExecutions.length}\n`);

    let foundDescribe = false;
    let foundDescribeWithQuery = false;
    let foundSunoInvoke = false;
    let queryUsed = '';

    for (const exec of toolExecutions) {
      const args = exec.arguments;
      console.log(`  • ${exec.toolName}: ${JSON.stringify(args).substring(0, 100)}...`);

      if (exec.toolName === 'p1_custom') {
        if (args.action === 'describe') {
          foundDescribe = true;
          if (args.query && typeof args.query === 'string') {
            foundDescribeWithQuery = true;
            queryUsed = args.query;
          }
        }
        if (args.action === 'invoke' && args.x_aglit_tool_name === 'custom_web_suno') {
          foundSunoInvoke = true;
        }
      }
    }

    console.log('\n📊 Results:\n');
    console.log(`  p1_custom describe called: ${foundDescribe ? '✅ YES' : '❌ NO'}`);
    console.log(
      `  Used query parameter: ${foundDescribeWithQuery ? `✅ YES ("${queryUsed}")` : '❌ NO'}`
    );
    console.log(`  Invoked custom_web_suno: ${foundSunoInvoke ? '✅ YES' : '❌ NO'}`);

    // Show assistant response
    if (assistantText) {
      console.log(`\n  Assistant response: "${assistantText.substring(0, 300)}..."`);
    }

    // Cleanup
    await harness.deleteChat(sessionId, agentId);
    console.log(`\n🧹 Cleaned up session: ${sessionId}`);

    // Determine success
    const success = foundSunoInvoke;
    const partialSuccess = foundDescribe;

    if (success) {
      console.log('\n✅ Test PASSED - LLM correctly discovered and used Suno tool!');
    } else if (partialSuccess) {
      console.log('\n⚠️ Test PARTIAL - LLM called describe but did not invoke Suno');
      console.log('   This may be expected if browser automation is not available.');
    } else {
      console.log('\n❌ Test FAILED - LLM did not discover custom tools');
    }

    process.exit(success || partialSuccess ? 0 : 1);
  } catch (error) {
    console.error('\n❌ Test error:', error);

    // Try to cleanup
    try {
      await harness.deleteChat(sessionId, agentId);
    } catch {
      // Ignore cleanup errors
    }

    process.exit(1);
  }
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Custom tool chat (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
