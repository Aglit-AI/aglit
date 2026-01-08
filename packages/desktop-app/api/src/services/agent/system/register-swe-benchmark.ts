/**
 * Script to register SWE benchmark as a prompt set
 *
 * Run with: npx tsx packages/desktop-app/api/src/services/agent/system/register-swe-benchmark.ts
 *
 * Prerequisites: Desktop app must be running (pnpm run dev)
 */

import { createIpcFetch } from '@aglit-ai/sdk';
import { SWE_BENCHMARK_PROMPTS, SWE_STATS } from './swe-benchmark-prompts';

const ipcFetch = createIpcFetch();

async function registerSWEBenchmark() {
  console.log('Registering SWE Benchmark prompt set...');
  console.log(`Total prompts: ${SWE_STATS.total}`);
  console.log('Languages:', Object.keys(SWE_STATS.byLanguage).join(', '));
  console.log('Task types:', Object.keys(SWE_STATS.byTaskType).join(', '));

  // Convert to prompt set format
  const prompts = SWE_BENCHMARK_PROMPTS.map(p => ({
    text: p.phrase,
  }));

  const payload = {
    jsonrpc: '2.0',
    id: '1',
    method: 'tools/call',
    params: {
      name: 'p1_agent',
      arguments: {
        action: 'create_prompt_set',
        name: 'swe-benchmark-v1',
        description: `SWE Benchmark - ${SWE_STATS.total} software engineering tasks across 7 languages (Python, TypeScript, JavaScript, Go, Rust, Java, C++) and 5 task types (bug fix, feature, refactor, test, analysis). Inspired by SWE-bench Multilingual and SWE-PolyBench.`,
        prompts,
        x_aglit_tool_reason: 'Registering SWE benchmark prompt set',
      },
    },
  };

  try {
    const response = await ipcFetch('http://ipc/agents/root-agent/tools/execute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();
    console.log('\nPrompt set created successfully!');
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('\nFailed to register prompt set:', error);
    console.log('\nMake sure the desktop app is running: pnpm run dev');
    process.exit(1);
  }
}

// Also export functions for programmatic use
export async function createSWEPromptSet(options?: {
  name?: string;
  language?: string;
  taskType?: string;
  maxPrompts?: number;
}) {
  const { name = 'swe-benchmark', language, taskType, maxPrompts } = options || {};

  let filteredPrompts = SWE_BENCHMARK_PROMPTS;

  if (language) {
    filteredPrompts = filteredPrompts.filter(p => p.tags?.includes(language));
  }
  if (taskType) {
    filteredPrompts = filteredPrompts.filter(p => p.tags?.includes(taskType));
  }
  if (maxPrompts && maxPrompts < filteredPrompts.length) {
    // Shuffle and take first N
    filteredPrompts = [...filteredPrompts].sort(() => Math.random() - 0.5).slice(0, maxPrompts);
  }

  return {
    name,
    description: `SWE Benchmark subset: ${filteredPrompts.length} prompts${language ? ` (${language})` : ''}${taskType ? ` (${taskType})` : ''}`,
    prompts: filteredPrompts.map(p => ({ text: p.phrase })),
  };
}

// Run when executed directly
if (require.main === module || process.argv[1]?.includes('register-swe-benchmark')) {
  registerSWEBenchmark().catch(console.error);
}

// To run this script:
// npx tsx packages/desktop-app/api/src/services/agent/system/register-swe-benchmark.ts
