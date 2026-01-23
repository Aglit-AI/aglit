/**
 * gemini-ttft-tool-count.e2e.test.ts
 *
 * Measures Time To First Token (TTFT) for Gemini 3 Flash with varying tool counts.
 * This helps identify the latency impact of tool schema size on initial response time.
 *
 * Run with:
 *   1. Start the dev server: pnpm run dev
 *   2. Run the test: npx tsx packages/desktop-app/api/src/services/provider/adapters/gemini-ttft-tool-count.e2e.test.ts
 */

import { ChatApiEndpoint, requestChatApi } from '@aglit-ai/types';
import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

// Gemini 3 Flash
const GEMINI_MODEL = 'gemini-3-flash-preview';

// All available first-party tools (22 total)
const ALL_TOOLS = [
  'p1_browser',
  'p1_desktop',
  'p1_file',
  'p1_model',
  'p1_approvals',
  'p1_agent',
  'p1_avatar',
  'p1_camera',
  'p1_chat',
  'p1_custom',
  'p1_device',
  'p1_mcp',
  'p1_memory',
  'p1_office',
  'p1_profile',
  'p1_remote',
  'p1_system',
  'p1_system_emit_live_stream',
  'p1_task',
  'p1_todo',
  'p1_tool',
  'p1_terminal',
];

// Tool count configurations to test
const TOOL_COUNTS = [0, 1, 5, 10, 15, 22];

// Number of runs per configuration for statistical significance
const RUNS_PER_CONFIG = 3;

/**
 * Shuffle array and return first N elements (random selection).
 */
function getRandomTools(count: number): string[] {
  if (count === 0) return [];
  if (count >= ALL_TOOLS.length) return [...ALL_TOOLS];

  const shuffled = [...ALL_TOOLS].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

interface TTFTResult {
  toolCount: number;
  toolIds: string[];
  ttftMs: number | null;
  totalMs: number;
  textDeltaCount: number;
  success: boolean;
  error?: string;
}

interface AggregatedResult {
  toolCount: number;
  runs: TTFTResult[];
  avgTtftMs: number | null;
  minTtftMs: number | null;
  maxTtftMs: number | null;
  p50TtftMs: number | null;
  avgTotalMs: number;
  successRate: number;
}

/**
 * Measure TTFT by streaming a message and timing the first text_delta event.
 */
async function measureTTFT(
  agentId: string,
  prompt: string,
  timeoutMs: number = 60000
): Promise<{
  ttftMs: number | null;
  totalMs: number;
  textDeltaCount: number;
  success: boolean;
  error?: string;
}> {
  const startTime = Date.now();
  let firstDeltaTime: number | null = null;
  let textDeltaCount = 0;
  let sessionEnded = false;

  return new Promise(resolve => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      resolve({
        ttftMs: firstDeltaTime ? firstDeltaTime - startTime : null,
        totalMs: Date.now() - startTime,
        textDeltaCount,
        success: false,
        error: 'Timeout waiting for response',
      });
    }, timeoutMs);

    const sessionId = `ttft-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    requestChatApi({
      baseUrl: harness.baseUrl,
      endpoint: ChatApiEndpoint.PROVIDER_STREAM,
      params: {},
      query: { agentId, sessionId },
      headers: { Accept: 'text/event-stream' },
      body: { query: prompt },
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error('No response body');
        }

        const decoder = new TextDecoder();
        let buffer = '';

        while (!sessionEnded) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const jsonStr = line.slice(6);
            if (!jsonStr.trim() || jsonStr === '[DONE]') continue;

            try {
              const event = JSON.parse(jsonStr);

              if (event.type === 'text_delta') {
                if (firstDeltaTime === null) {
                  firstDeltaTime = Date.now();
                }
                textDeltaCount++;
              }

              if (
                event.type === 'session_stop' ||
                event.type === 'session_end' ||
                event.type === 'done'
              ) {
                sessionEnded = true;
              }
            } catch {
              // Skip malformed JSON
            }
          }
        }

        clearTimeout(timeout);
        resolve({
          ttftMs: firstDeltaTime ? firstDeltaTime - startTime : null,
          totalMs: Date.now() - startTime,
          textDeltaCount,
          success: textDeltaCount > 0,
          error: textDeltaCount === 0 ? 'No text_delta events received' : undefined,
        });
      })
      .catch(error => {
        clearTimeout(timeout);
        resolve({
          ttftMs: null,
          totalMs: Date.now() - startTime,
          textDeltaCount: 0,
          success: false,
          error: error.message,
        });
      });
  });
}

/**
 * Create a test agent with specified tool count.
 */
async function createTestAgent(toolIds: string[]): Promise<string> {
  const agent = await harness.createTestAgent({
    name: `TTFT Test (${toolIds.length} tools)`,
    provider: 'gemini',
    model: GEMINI_MODEL,
    toolIds,
    systemPrompt: 'You are a helpful assistant. Respond concisely.',
    hidden: true,
  });
  return agent.id;
}

/**
 * Calculate statistics from an array of numbers.
 */
function calculateStats(values: number[]): { avg: number; min: number; max: number; p50: number } {
  if (values.length === 0) {
    return { avg: 0, min: 0, max: 0, p50: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    avg: Math.round(sum / sorted.length),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p50: sorted[Math.floor(sorted.length / 2)],
  };
}

async function main() {
  console.log(`🔬 Gemini 3 Flash (${GEMINI_MODEL}) TTFT vs Tool Count Benchmark\n`);
  console.log('='.repeat(70));
  console.log(
    `Testing ${TOOL_COUNTS.length} tool count configurations with ${RUNS_PER_CONFIG} runs each.`
  );
  console.log('Tools are randomly selected for each configuration.\n');

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  const testPrompt = 'hello';
  const aggregatedResults: AggregatedResult[] = [];

  for (const toolCount of TOOL_COUNTS) {
    const toolIds = getRandomTools(toolCount);
    console.log(`\n📊 Testing with ${toolCount} tools...`);
    if (toolIds.length > 0 && toolIds.length <= 5) {
      console.log(`   Tools: ${toolIds.join(', ')}`);
    } else if (toolIds.length > 5) {
      console.log(`   Tools: ${toolIds.slice(0, 3).join(', ')}... and ${toolIds.length - 3} more`);
    }

    const runs: TTFTResult[] = [];

    for (let run = 1; run <= RUNS_PER_CONFIG; run++) {
      process.stdout.write(`   Run ${run}/${RUNS_PER_CONFIG}: `);

      try {
        const agentId = await createTestAgent(toolIds);
        const result = await measureTTFT(agentId, testPrompt);

        const ttftResult: TTFTResult = {
          toolCount,
          toolIds,
          ...result,
        };
        runs.push(ttftResult);

        if (result.success) {
          console.log(`✅ TTFT=${result.ttftMs}ms, Total=${result.totalMs}ms`);
        } else {
          console.log(`❌ ${result.error}`);
        }
      } catch (error: any) {
        console.log(`❌ ${error.message}`);
        runs.push({
          toolCount,
          toolIds,
          ttftMs: null,
          totalMs: 0,
          textDeltaCount: 0,
          success: false,
          error: error.message,
        });
      }
    }

    // Calculate aggregated stats
    const successfulRuns = runs.filter(r => r.success && r.ttftMs !== null);
    const ttftValues = successfulRuns.map(r => r.ttftMs!);
    const totalValues = runs.map(r => r.totalMs);

    const ttftStats = calculateStats(ttftValues);
    const totalStats = calculateStats(totalValues);

    aggregatedResults.push({
      toolCount,
      runs,
      avgTtftMs: ttftValues.length > 0 ? ttftStats.avg : null,
      minTtftMs: ttftValues.length > 0 ? ttftStats.min : null,
      maxTtftMs: ttftValues.length > 0 ? ttftStats.max : null,
      p50TtftMs: ttftValues.length > 0 ? ttftStats.p50 : null,
      avgTotalMs: totalStats.avg,
      successRate: (successfulRuns.length / runs.length) * 100,
    });
  }

  // Cleanup
  console.log('\n🧹 Cleaning up test agents...');
  await harness.cleanup();

  // Print summary table
  console.log('\n' + '='.repeat(70));
  console.log('📈 RESULTS SUMMARY\n');
  console.log('Tools | Avg TTFT | Min TTFT | Max TTFT | P50 TTFT | Avg Total | Success');
  console.log('-'.repeat(70));

  for (const result of aggregatedResults) {
    const avgTtft = result.avgTtftMs !== null ? `${result.avgTtftMs}ms` : 'N/A';
    const minTtft = result.minTtftMs !== null ? `${result.minTtftMs}ms` : 'N/A';
    const maxTtft = result.maxTtftMs !== null ? `${result.maxTtftMs}ms` : 'N/A';
    const p50Ttft = result.p50TtftMs !== null ? `${result.p50TtftMs}ms` : 'N/A';
    const avgTotal = `${result.avgTotalMs}ms`;
    const success = `${result.successRate.toFixed(0)}%`;

    console.log(
      `${String(result.toolCount).padStart(5)} | ${avgTtft.padStart(8)} | ${minTtft.padStart(8)} | ${maxTtft.padStart(8)} | ${p50Ttft.padStart(8)} | ${avgTotal.padStart(9)} | ${success.padStart(7)}`
    );
  }

  // Calculate and display latency increase per tool
  console.log('\n' + '='.repeat(70));
  console.log('📊 ANALYSIS\n');

  const successfulResults = aggregatedResults.filter(r => r.avgTtftMs !== null);
  if (successfulResults.length >= 2) {
    const first = successfulResults[0];
    const last = successfulResults[successfulResults.length - 1];

    if (first.avgTtftMs !== null && last.avgTtftMs !== null) {
      const ttftDiff = last.avgTtftMs - first.avgTtftMs;
      const toolDiff = last.toolCount - first.toolCount;
      const msPerTool = toolDiff > 0 ? (ttftDiff / toolDiff).toFixed(2) : 'N/A';

      console.log(`Base TTFT (0 tools): ${first.avgTtftMs}ms`);
      console.log(`Max TTFT (${last.toolCount} tools): ${last.avgTtftMs}ms`);
      console.log(
        `TTFT increase: ${ttftDiff}ms (+${((ttftDiff / first.avgTtftMs) * 100).toFixed(1)}%)`
      );
      console.log(`Latency per tool: ~${msPerTool}ms/tool`);
    }
  }

  // Regression check
  console.log('\n💡 Observations:');
  const zeroToolResult = aggregatedResults.find(r => r.toolCount === 0);
  const maxToolResult = aggregatedResults.find(r => r.toolCount === ALL_TOOLS.length);

  if (zeroToolResult?.avgTtftMs && maxToolResult?.avgTtftMs) {
    const overhead = maxToolResult.avgTtftMs - zeroToolResult.avgTtftMs;
    if (overhead > 500) {
      console.log(`   ⚠️  Tool schema overhead is significant: ${overhead}ms`);
      console.log('   Consider: Tool schema caching, lazy loading, or schema compression');
    } else if (overhead > 200) {
      console.log(`   ℹ️  Moderate tool schema overhead: ${overhead}ms`);
    } else {
      console.log(`   ✅ Tool schema overhead is minimal: ${overhead}ms`);
    }
  }

  console.log('\n✅ Benchmark complete');
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Gemini TTFT tool count (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('❌ Benchmark failed:', error);
    process.exit(1);
  });
}
