/**
 * E2E tests for custom_suno (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_suno/custom_suno.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const sanitized = stripExecutionIdSuffix(textToParse).replace(/[\x00-\x1F\x7F\u2028\u2029]/g, ' ');
  return JSON.parse(sanitized);
}

async function invokeSuno(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_suno', payload },
    'root-agent',
    { timeout: 120000 }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = parseToolResultJson(result);
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsed?.result ?? parsed;
}

async function ensureSunoAvailable(): Promise<void> {
  const describe = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe', limit: 200 },
    'root-agent',
    { timeout: 120000 }
  );
  if (!describe.success) {
    throw new Error(describe.error || 'Failed to describe custom tools');
  }
  const rawContent = describe.rawResult?.content?.[0];
  const rawText =
    rawContent?.type === 'text' && rawContent.text ? rawContent.text : describe.response || '';
  const trimmed = stripExecutionIdSuffix(rawText);
  if (!trimmed.includes('custom_suno')) {
    throw new Error('custom_suno not listed in p1_custom describe output');
  }
}

async function main() {
  console.log('🧪 custom_suno E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeSuno({ action: 'generate_song', prompt: 'lofi sunset beat' });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'generate_song', passed: ok });
    console.log(ok ? '✅ generate_song' : '❌ generate_song');
  } catch (error) {
    console.error('❌ generate_song threw:', error);
    results.push({ name: 'generate_song', passed: false });
  }

  try {
    const result = await invokeSuno({ action: 'list_songs' });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'list_songs', passed: ok });
    console.log(ok ? '✅ list_songs' : '❌ list_songs');
  } catch (error) {
    console.error('❌ list_songs threw:', error);
    results.push({ name: 'list_songs', passed: false });
  }

  try {
    const result = await invokeSuno({ action: 'play_song', songUrl: 'https://suno.com' });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'play_song', passed: ok });
    console.log(ok ? '✅ play_song' : '❌ play_song');
  } catch (error) {
    console.error('❌ play_song threw:', error);
    results.push({ name: 'play_song', passed: false });
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  for (const r of results) {
    console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
  }
  console.log(`\n   ${passed}/${total} tests passed`);

  if (passed < total) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
