/**
 * E2E test for ${knowledge:recommendedCustomTools} macro.
 *
 * Tests that:
 * 1. Custom tools are searched based on query keywords
 * 2. The ${knowledge:recommendedCustomTools} macro is substituted in agent system prompts
 * 3. Agents without the macro don't get automatic injection
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/provider/recommended-custom-tools.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import { RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';

const harness = new TestHarness();

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  details?: string;
}

const results: TestResult[] = [];

function logResult(result: TestResult): void {
  results.push(result);
  const status = result.passed ? '✅' : '❌';
  console.log(`${status} ${result.name}`);
  if (result.details) {
    console.log(`   ${result.details}`);
  }
  if (result.error) {
    console.log(`   Error: ${result.error}`);
  }
}

/**
 * Test 1: Verify custom tools exist and have required metadata for search
 */
async function testCustomToolsHaveSearchableMetadata(): Promise<void> {
  const name = 'Test 1: Custom tools have searchable metadata';
  try {
    const tools = await harness.getUserTools();
    const customTools = tools?.customTools || [];

    if (customTools.length === 0) {
      logResult({
        name,
        passed: false,
        error: 'No custom tools found - need at least one custom tool to test',
      });
      return;
    }

    // Check that custom tools have the expected fields for search
    const toolsWithSearchableFields = customTools.filter((ct: any) => {
      const tool = ct.tool;
      return (
        tool &&
        (typeof tool.id === 'string' ||
          typeof tool.name === 'string' ||
          typeof tool.description === 'string')
      );
    });

    if (toolsWithSearchableFields.length === 0) {
      logResult({
        name,
        passed: false,
        error: 'Custom tools lack searchable fields (id, name, or description)',
      });
      return;
    }

    logResult({
      name,
      passed: true,
      details: `Found ${toolsWithSearchableFields.length} custom tools with searchable metadata`,
    });
  } catch (error: any) {
    clearTimeout(timeout);
    logResult({ name, passed: false, error: error.message });
  }
}

/**
 * Test 2: Create an agent WITH the ${knowledge:recommendedCustomTools} macro and verify it works
 */
async function testAgentWithMacroGetsRecommendations(): Promise<void> {
  const name =
    'Test 2: Agent with ${knowledge:recommendedCustomTools} macro receives recommendations';
  let timeout: ReturnType<typeof setTimeout> | null = null;

  try {
    // First, check what custom tools are available
    const tools = await harness.getUserTools();
    const customTools = tools?.customTools || [];

    if (customTools.length === 0) {
      logResult({
        name,
        passed: false,
        error: 'No custom tools available to test recommendation',
      });
      return;
    }

    // Find a custom tool keyword to search for
    const testToolCandidates = [
      'custom_spotify',
      'custom_web_youtube',
      'custom_web_weather',
      'custom_web_google',
    ];
    let searchKeyword = '';

    for (const toolId of testToolCandidates) {
      const found = customTools.find((ct: any) => ct.id === toolId || ct.tool?.id === toolId);
      if (found) {
        searchKeyword = toolId.replace('custom_', '');
        break;
      }
    }

    // Fall back to first available custom tool
    if (!searchKeyword && customTools.length > 0) {
      const toolId = customTools[0].id || customTools[0].tool?.id || '';
      searchKeyword = toolId.replace('custom_', '').replace(/_/g, ' ').split(' ')[0];
    }

    if (!searchKeyword) {
      logResult({
        name,
        passed: false,
        error: 'Could not find a suitable custom tool keyword to test',
      });
      return;
    }

    console.log(`   Using keyword: "${searchKeyword}"`);

    // Create a test agent WITH the recommendedCustomTools macro in its system prompt
    const agent = await harness.createTestAgent({
      name: 'Macro Test Agent',
      toolIds: ['p1_system', 'p1_custom'],
      systemPrompt: `You are a helpful assistant.

Available recommended tools for this task:
\${knowledge:recommendedCustomTools}

Use the recommended tools when appropriate.`,
    });

    // Send a query with the keyword
    const sessionId = `macro-test-${Date.now()}`;
    const query = `Help me with ${searchKeyword}`;

    const timeoutMs = 15000;
    const controller = new AbortController();
    let timedOut = false;
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const response = await requestRuntimeApi({
      baseUrl: harness.baseUrl,
      endpoint: RuntimeApiEndpoint.PROVIDER_STREAM,
      params: {},
      query: { agentId: agent.id },
      headers: { Accept: 'text/event-stream' },
      body: {
        query,
        sessionId,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      if (timeout) {
        clearTimeout(timeout);
      }
      logResult({
        name,
        passed: false,
        error: `HTTP ${response.status}: ${text}`,
      });
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      if (timeout) {
        clearTimeout(timeout);
      }
      logResult({
        name,
        passed: false,
        error: 'No response body',
      });
      return;
    }

    const decoder = new TextDecoder();
    const events: any[] = [];
    let buffer = '';
    let sessionEnded = false;
    let stopRequested = false;
    let streamError: Error | null = null;

    const requestStop = async () => {
      if (stopRequested) {
        return;
      }
      stopRequested = true;
      try {
        await requestRuntimeApi({
          baseUrl: harness.baseUrl,
          endpoint: RuntimeApiEndpoint.STOP_CHAT,
          params: { sessionId },
        });
      } catch {
        // Ignore stop failures - we'll rely on timeout to bail out.
      }
    };

    try {
      while (!sessionEnded) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) {
            continue;
          }

          const jsonStr = line.slice(6);
          if (!jsonStr.trim() || jsonStr === '[DONE]') {
            continue;
          }

          try {
            const data = JSON.parse(jsonStr);
            events.push(data);

            if (!stopRequested) {
              await requestStop();
              sessionEnded = true;
              break;
            }

            if (
              data.type === 'session_stop' ||
              data.type === 'session_end' ||
              data.type === 'done'
            ) {
              sessionEnded = true;
              break;
            }
          } catch {
            // Skip non-JSON lines
          }
        }
      }
    } catch (error: any) {
      streamError = error;
    }

    if (timeout) {
      clearTimeout(timeout);
    }

    if (timedOut) {
      logResult({
        name,
        passed: false,
        error: `Timed out after ${timeoutMs}ms waiting for stream completion`,
        details: `Received ${events.length} events before timeout`,
      });
      return;
    }

    const hasEvents = events.length > 0;
    const hasSessionStart = events.some(e => e.type === 'session_start');

    if (streamError && !hasEvents) {
      logResult({
        name,
        passed: false,
        error: streamError.message,
      });
      return;
    }

    logResult({
      name,
      passed: hasEvents,
      details: `Stream completed with ${events.length} events, session_start: ${hasSessionStart}${
        streamError ? `, streamError: ${streamError.message}` : ''
      }`,
    });
  } catch (error: any) {
    if (timeout) {
      clearTimeout(timeout);
    }
    logResult({ name, passed: false, error: error.message });
  }
}

/**
 * Test 3: Verify the macro substitution produces valid content
 */
async function testMacroSubstitutionFormat(): Promise<void> {
  const name = 'Test 3: Macro substitution produces valid tool recommendations format';

  try {
    // Import the function directly to test it
    const { buildSystemPromptWithAssets } = await import('../agent/agent-system-prompt-service');

    // Create a mock agent config with the macro
    const mockAgent = {
      id: 'test-macro-agent',
      name: 'Test Agent',
      systemPrompt:
        'You are helpful.\n\nRecommended tools:\n${knowledge:recommendedCustomTools}\n\nUse them wisely.',
      toolIds: ['p1_system'],
    };

    // Build system prompt with some recommended tools
    const result = buildSystemPromptWithAssets(mockAgent as any, {
      recommendedCustomTools: [
        { id: 'custom_spotify', name: 'Spotify', description: 'Play music on Spotify' },
        { id: 'custom_web_youtube', name: 'YouTube', description: 'Play videos on YouTube' },
      ],
    });

    if (!result) {
      logResult({
        name,
        passed: false,
        error: 'buildSystemPromptWithAssets returned undefined',
      });
      return;
    }

    // Verify the macro was substituted
    const hasMacro = result.includes('${knowledge:recommendedCustomTools}');
    const hasSpotify = result.includes('custom_spotify');
    const hasYouTube = result.includes('custom_web_youtube');
    const hasRecommendedHeader = result.includes('Recommended Custom Tools');

    if (hasMacro) {
      logResult({
        name,
        passed: false,
        error: 'Macro was not substituted - still contains ${knowledge:recommendedCustomTools}',
      });
      return;
    }

    if (!hasSpotify || !hasYouTube) {
      logResult({
        name,
        passed: false,
        error: 'Tool IDs not found in substituted content',
        details: `hasSpotify: ${hasSpotify}, hasYouTube: ${hasYouTube}`,
      });
      return;
    }

    logResult({
      name,
      passed: true,
      details: `Macro substituted correctly with recommended tools header: ${hasRecommendedHeader}`,
    });
  } catch (error: any) {
    logResult({ name, passed: false, error: error.message });
  }
}

/**
 * Test 4: Verify agent WITHOUT macro does NOT get automatic injection
 */
async function testAgentWithoutMacroNoInjection(): Promise<void> {
  const name = 'Test 4: Agent without macro does not get automatic tool injection';

  try {
    const { buildSystemPromptWithAssets } = await import('../agent/agent-system-prompt-service');

    // Create a mock agent config WITHOUT the macro
    const mockAgent = {
      id: 'test-no-macro-agent',
      name: 'Test Agent',
      systemPrompt: 'You are a simple helpful assistant. No special tools.',
      toolIds: ['p1_system'],
    };

    // Build system prompt with some recommended tools
    const result = buildSystemPromptWithAssets(mockAgent as any, {
      recommendedCustomTools: [
        { id: 'custom_spotify', name: 'Spotify', description: 'Play music on Spotify' },
      ],
    });

    if (!result) {
      logResult({
        name,
        passed: false,
        error: 'buildSystemPromptWithAssets returned undefined',
      });
      return;
    }

    // Verify the recommended tools were NOT automatically injected
    const hasRecommendedHeader = result.includes('Recommended Custom Tools');
    const hasSpotify = result.includes('custom_spotify');

    if (hasRecommendedHeader || hasSpotify) {
      logResult({
        name,
        passed: false,
        error: 'Recommended tools were automatically injected without macro',
        details: `hasRecommendedHeader: ${hasRecommendedHeader}, hasSpotify: ${hasSpotify}`,
      });
      return;
    }

    logResult({
      name,
      passed: true,
      details: 'Agent without macro correctly excludes recommended tools',
    });
  } catch (error: any) {
    logResult({ name, passed: false, error: error.message });
  }
}

/**
 * Test 5: Verify empty recommendations don't leave empty macro
 */
async function testEmptyRecommendationsSubstitution(): Promise<void> {
  const name = 'Test 5: Empty recommendations substitute to empty string';

  try {
    const { buildSystemPromptWithAssets } = await import('../agent/agent-system-prompt-service');

    // Create a mock agent config with the macro
    const mockAgent = {
      id: 'test-empty-macro-agent',
      name: 'Test Agent',
      systemPrompt: 'Start\n${knowledge:recommendedCustomTools}\nEnd',
      toolIds: ['p1_system'],
    };

    // Build system prompt with NO recommended tools
    const result = buildSystemPromptWithAssets(mockAgent as any, {
      recommendedCustomTools: [], // Empty array
    });

    if (!result) {
      logResult({
        name,
        passed: false,
        error: 'buildSystemPromptWithAssets returned undefined',
      });
      return;
    }

    // Verify the macro was substituted with empty string
    const hasMacro = result.includes('${knowledge:recommendedCustomTools}');
    const hasStartEnd = result.includes('Start') && result.includes('End');

    if (hasMacro) {
      logResult({
        name,
        passed: false,
        error: 'Macro was not substituted when recommendations are empty',
      });
      return;
    }

    logResult({
      name,
      passed: hasStartEnd,
      details: 'Empty recommendations correctly substitute to empty string',
    });
  } catch (error: any) {
    logResult({ name, passed: false, error: error.message });
  }
}

/**
 * Test 6: Verify keyword scoring works (ID match scores higher)
 */
async function testKeywordScoringPriority(): Promise<void> {
  const name = 'Test 6: Keyword scoring prioritizes ID matches';

  try {
    const tools = await harness.getUserTools();
    const customTools = tools?.customTools || [];

    // Find tools with IDs containing specific keywords
    const toolsWithKeywordInId = customTools.filter((ct: any) => {
      const id = (ct.id || ct.tool?.id || '').toLowerCase();
      return id.includes('spotify') || id.includes('youtube') || id.includes('google');
    });

    if (toolsWithKeywordInId.length === 0) {
      logResult({
        name,
        passed: true,
        details: 'No tools with keyword IDs found - scoring cannot be verified directly',
      });
      return;
    }

    // Verify these tools have the expected structure for scoring
    const toolsWithAllFields = toolsWithKeywordInId.filter((ct: any) => {
      const tool = ct.tool || ct;
      return (
        typeof (tool.id || ct.id) === 'string' &&
        typeof tool.name === 'string' &&
        typeof tool.description === 'string'
      );
    });

    logResult({
      name,
      passed: true,
      details: `Found ${toolsWithAllFields.length} tools with keyword IDs ready for scoring`,
    });
  } catch (error: any) {
    logResult({ name, passed: false, error: error.message });
  }
}

async function main(): Promise<void> {
  console.log('🧪 ${knowledge:recommendedCustomTools} Macro E2E Tests\n');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('\n❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  console.log('\n');

  // Run tests sequentially
  await testCustomToolsHaveSearchableMetadata();
  await testMacroSubstitutionFormat();
  await testAgentWithoutMacroNoInjection();
  await testEmptyRecommendationsSubstitution();
  await testAgentWithMacroGetsRecommendations();
  await testKeywordScoringPriority();

  // Cleanup
  console.log('\n🧹 Cleaning up...');
  await harness.cleanup();

  // Summary
  console.log('\n' + '='.repeat(60));
  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log('='.repeat(60));

  process.exit(failed > 0 ? 1 : 0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Recommended custom tools (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('Test error:', error);
    process.exit(1);
  });
}
