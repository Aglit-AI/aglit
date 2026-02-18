/**
 * Specific test cases for ${knowledge:recommendedCustomTools} macro.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/provider/recommended-custom-tools-specific.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

interface TestCase {
  query: string;
  expectedToolKeyword: string;
  description: string;
}

const testCases: TestCase[] = [
  {
    query: 'make EDM music',
    expectedToolKeyword: 'suno',
    description: 'EDM music query should recommend Suno tool',
  },
  {
    query: 'make music',
    expectedToolKeyword: 'suno',
    description: 'Generic music query should recommend Suno tool',
  },
  {
    query: 'get me my latest messages on Linkedin',
    expectedToolKeyword: 'linkedin',
    description: 'LinkedIn messages query should recommend LinkedIn tool',
  },
  {
    query: 'Ask gemini to make a photo of potato',
    expectedToolKeyword: 'gemini',
    description: 'Gemini photo query should recommend Gemini tool',
  },
  {
    query: 'check my amazon shopping cart',
    expectedToolKeyword: 'amazon',
    description: 'Amazon cart query should recommend Amazon tool',
  },
  {
    query: 'track my amazon orders',
    expectedToolKeyword: 'amazon',
    description: 'Amazon orders query should recommend Amazon tool',
  },
  {
    query: 'show datadog alerts',
    expectedToolKeyword: 'datadog',
    description: 'Datadog alerts query should recommend Datadog tool',
  },
  {
    query: 'view logs in datadog',
    expectedToolKeyword: 'datadog',
    description: 'Datadog logs query should recommend Datadog tool',
  },
  {
    query: 'check infrastructure monitoring',
    expectedToolKeyword: 'datadog',
    description: 'Infrastructure monitoring query should recommend Datadog tool',
  },
];

const RECOMMENDED_TOOL_STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'also',
  'and',
  'any',
  'are',
  'but',
  'can',
  'could',
  'did',
  'does',
  'for',
  'from',
  'have',
  'help',
  'how',
  'into',
  'just',
  'like',
  'make',
  'need',
  'now',
  'please',
  'should',
  'some',
  'than',
  'that',
  'the',
  'their',
  'then',
  'there',
  'this',
  'those',
  'want',
  'what',
  'when',
  'where',
  'who',
  'we',
  'with',
  'many',
  'you',
  'your',
  'create',
  'find',
  'get',
  'show',
  'tell',
  'why',
]);

const MUSIC_INTENT_KEYWORDS = new Set([
  'audio',
  'beat',
  'beats',
  'compose',
  'composer',
  'edm',
  'instrumental',
  'lyrics',
  'lyric',
  'melody',
  'melodies',
  'music',
  'song',
  'songs',
  'track',
  'tracks',
]);

/**
 * Simulate the keyword search algorithm from provider-request-handler.ts
 * Updated scoring: categories (highest) > sample utterances > ID > name > description
 */
function searchRecommendedCustomTools(
  query: string,
  customTools: any[],
  limit: number = 5
): Array<{ id: string; name: string; description: string; score: number }> {
  if (!query || typeof query !== 'string') {
    return [];
  }

  // Extract keywords from query (simple tokenization)
  const queryLower = query.toLowerCase();
  const rawKeywords = queryLower
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w: string) => w.length > 2);
  const keywords = rawKeywords.filter(word => !RECOMMENDED_TOOL_STOPWORDS.has(word));
  const effectiveKeywords = keywords.length > 0 ? keywords : rawKeywords;
  const hasMusicIntent = rawKeywords.some(word => MUSIC_INTENT_KEYWORDS.has(word));

  if (effectiveKeywords.length === 0) {
    return [];
  }

  // Score tools by keyword relevance
  const scoredTools: Array<{ tool: any; score: number }> = [];

  for (const customTool of customTools) {
    const tool = customTool.tool || customTool;
    if (!tool) continue;

    const id = (tool.id || customTool.id || '').toLowerCase();
    const name = (tool.name || '').toLowerCase();
    const description = (tool.description || '').toLowerCase();
    const categoriesArr = (tool.categories || []).map((c: string) => c.toLowerCase());
    const categoriesStr = categoriesArr.join(' ');
    const utterancesArr = (tool.sampleUtterances || []).map((u: any) =>
      (typeof u === 'string' ? u : u.utterance || '').toLowerCase()
    );

    let score = 0;
    if (hasMusicIntent) {
      if (categoriesArr.includes('music')) {
        score += 30;
      }
      if (id.includes('suno') || name.includes('suno')) {
        score += 20;
      }
    }
    for (const keyword of effectiveKeywords) {
      // Categories: highest impact (20 points for exact match, 15 for partial)
      if (categoriesArr.some((c: string) => c === keyword)) {
        score += 20;
      } else if (categoriesStr.includes(keyword)) {
        score += 15;
      }

      // Sample utterances: high impact with fuzzy matching (12 points)
      for (const utterance of utterancesArr) {
        if (utterance.includes(keyword)) {
          score += 12;
          break; // Only count once per keyword
        }
      }

      // ID match (8 points)
      if (id.includes(keyword)) score += 8;

      // Name match (5 points)
      if (name.includes(keyword)) score += 5;

      // Description match (3 points)
      if (description.includes(keyword)) score += 3;
    }

    if (score > 0) {
      scoredTools.push({ tool: customTool, score });
    }
  }

  // Sort by score and take top results
  scoredTools.sort((a, b) => b.score - a.score);
  const topTools = scoredTools.slice(0, limit);

  // Convert to result format
  return topTools.map(({ tool: customTool, score }) => ({
    id: customTool.id || customTool.tool?.id || 'unknown',
    name: customTool.tool?.name || customTool.name || customTool.id || 'Unknown Tool',
    description: customTool.tool?.description || customTool.description || 'No description',
    score,
  }));
}

/**
 * Benchmark latency with simulated 1,000 tools
 */
function benchmarkLatency(realTools: any[], iterations: number = 100): void {
  console.log('\n⏱️  Latency Benchmark (1,000 simulated tools)\n');

  // Generate 1,000 fake tools based on real tool structure
  const simulatedTools: any[] = [];
  const categories = [
    'music',
    'video',
    'social',
    'productivity',
    'news',
    'shopping',
    'ai',
    'weather',
    'finance',
    'entertainment',
  ];
  const utterances = [
    'play {query}',
    'search for {query}',
    'open {app}',
    'get {info}',
    'show me {content}',
    'find {item}',
    'create {thing}',
    'send {message}',
    'check {status}',
    'update {record}',
  ];

  for (let i = 0; i < 1000; i++) {
    simulatedTools.push({
      id: `custom_tool_${i}`,
      tool: {
        id: `custom_tool_${i}`,
        name: `Tool ${i}`,
        description: `This is tool number ${i} that does various things like processing data and handling requests`,
        categories: [categories[i % categories.length], categories[(i + 3) % categories.length]],
        sampleUtterances: [
          { utterance: utterances[i % utterances.length] },
          { utterance: utterances[(i + 1) % utterances.length] },
        ],
      },
    });
  }

  // Add some tools that will match our test queries
  simulatedTools[500] = {
    id: 'custom_web_suno',
    tool: {
      id: 'custom_web_suno',
      name: 'Suno',
      description: 'Create AI-generated music',
      categories: ['music', 'ai', 'creative'],
      sampleUtterances: [{ utterance: 'make {genre} music' }, { utterance: 'create a song' }],
    },
  };

  const testQueries = [
    'make EDM music',
    'get me my latest messages on Linkedin',
    'Ask gemini to make a photo of potato',
    'play some jazz music on spotify',
    'search for weather in new york',
  ];

  // Warm up
  for (const query of testQueries) {
    searchRecommendedCustomTools(query, simulatedTools, 5);
  }

  // Benchmark
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const query = testQueries[i % testQueries.length];
    const start = performance.now();
    searchRecommendedCustomTools(query, simulatedTools, 5);
    const end = performance.now();
    times.push(end - start);
  }

  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const min = Math.min(...times);
  const max = Math.max(...times);
  const p95 = times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)];

  console.log(`   Tools: 1,000`);
  console.log(`   Iterations: ${iterations}`);
  console.log(`   ─────────────────────────`);
  console.log(`   Average: ${avg.toFixed(2)}ms`);
  console.log(`   Min: ${min.toFixed(2)}ms`);
  console.log(`   Max: ${max.toFixed(2)}ms`);
  console.log(`   P95: ${p95.toFixed(2)}ms`);
  console.log(`   ─────────────────────────`);

  if (avg < 10) {
    console.log(`   ✅ Performance is good (< 10ms)`);
  } else if (avg < 50) {
    console.log(`   ⚠️  Performance is acceptable (< 50ms)`);
  } else {
    console.log(`   ❌ Performance may need optimization (> 50ms)`);
  }
}

async function main(): Promise<void> {
  console.log('🧪 Specific Query -> Tool Recommendation Tests\n');
  console.log('='.repeat(70));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('\n❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  // Fetch all custom tools
  const tools = await harness.getUserTools();
  const customTools = tools?.customTools || [];

  console.log(`\n📦 Found ${customTools.length} custom tools\n`);

  // List available tool IDs for reference
  const toolIds = customTools.map((ct: any) => ct.id || ct.tool?.id).filter(Boolean);
  console.log(
    'Available tools:',
    toolIds.slice(0, 15).join(', '),
    toolIds.length > 15 ? '...' : ''
  );
  console.log('');

  let passed = 0;
  let failed = 0;

  for (const testCase of testCases) {
    console.log(`\n📝 Test: "${testCase.query}"`);
    console.log(`   Expected: Tool containing "${testCase.expectedToolKeyword}"`);

    const recommendations = searchRecommendedCustomTools(testCase.query, customTools, 5);

    if (recommendations.length === 0) {
      console.log(`   ❌ FAILED - No tools recommended`);
      console.log(
        `   Keywords extracted: ${testCase.query
          .toLowerCase()
          .replace(/[^\w\s]/g, ' ')
          .split(/\s+/)
          .filter(w => w.length > 2)
          .join(', ')}`
      );
      failed++;
      continue;
    }

    console.log(`   Recommendations:`);
    for (const rec of recommendations) {
      console.log(`     - ${rec.id} (score: ${rec.score})`);
    }

    // Check if expected tool is in top recommendations
    const foundExpected = recommendations.some(rec =>
      rec.id.toLowerCase().includes(testCase.expectedToolKeyword.toLowerCase())
    );

    if (foundExpected) {
      console.log(`   ✅ PASSED - Found "${testCase.expectedToolKeyword}" in recommendations`);
      passed++;
    } else {
      console.log(`   ❌ FAILED - "${testCase.expectedToolKeyword}" not in recommendations`);
      failed++;
    }
  }

  // Run latency benchmark
  benchmarkLatency(customTools, 100);

  // Summary
  console.log('\n' + '='.repeat(70));
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log('='.repeat(70));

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
