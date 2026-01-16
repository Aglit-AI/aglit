/**
 * E2E tests for custom_gemini (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_gemini/custom_gemini.e2e.test.ts
 *
 * Tests:
 *   1. open - Open Gemini homepage
 *   2. send_chat - Send "Hello world" and check response
 *   3. generate_image - Generate a penguin image
 *   4. attach_image - Attach a blue square and ask what it sees
 */

import { TestHarness } from '@aglit-ai/testing';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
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
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  try {
    return JSON.parse(parsed);
  } catch {
    return parsed;
  }
}

async function invokeGemini(payload: Record<string, unknown>, timeoutMs = 120000) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_gemini', payload },
    'root-agent',
    { timeout: timeoutMs }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsed?.result ?? parsed;
}

interface TestResult {
  name: string;
  passed: boolean;
  details?: string;
}

async function main() {
  console.log('🧪 custom_gemini E2E Tests');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: TestResult[] = [];

  // Test 1: Open Gemini
  console.log('\n' + '─'.repeat(60));
  console.log('📝 Test 1: Open Gemini');
  console.log('─'.repeat(60));
  try {
    const result = await invokeGemini({ action: 'open', waitMs: 2000 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'open', passed: ok, details: result?.url });
    console.log(ok ? '✅ PASSED' : '❌ FAILED');
    if (result?.url) console.log(`   URL: ${result.url}`);
  } catch (error) {
    console.error('❌ FAILED:', error);
    results.push({ name: 'open', passed: false, details: String(error) });
  }

  // Test 2: Send "Hello world" and get response
  console.log('\n' + '─'.repeat(60));
  console.log('📝 Test 2: Send "Hello world" and check response');
  console.log('─'.repeat(60));
  try {
    console.log('   Sending: "Hello world"');
    const result = await invokeGemini(
      {
        action: 'send_chat',
        prompt: 'Hello world',
        waitForResponse: true,
        responseTimeoutMs: 30000,
        waitMs: 2000,
      },
      60000
    );
    const sent = Boolean(result?.data?.sent);
    const hasResponse =
      typeof result?.data?.response === 'string' && result.data.response.length > 0;
    const ok = Boolean(result?.success) && sent && hasResponse;
    results.push({
      name: 'send_chat (Hello world)',
      passed: ok,
      details: hasResponse ? result.data.response.substring(0, 200) : 'No response',
    });
    console.log(ok ? '✅ PASSED' : '❌ FAILED');
    if (result?.data?.response) {
      const truncated =
        result.data.response.length > 200
          ? result.data.response.substring(0, 200) + '...'
          : result.data.response;
      console.log(`   Response: "${truncated}"`);
    }
  } catch (error) {
    console.error('❌ FAILED:', error);
    results.push({ name: 'send_chat (Hello world)', passed: false, details: String(error) });
  }

  // Test 3: Generate a penguin image
  console.log('\n' + '─'.repeat(60));
  console.log('📝 Test 3: Generate image - "make a penguin"');
  console.log('─'.repeat(60));
  try {
    console.log('   Prompt: "make a penguin"');
    const result = await invokeGemini(
      {
        action: 'generate_image',
        prompt: 'make a penguin',
        responseTimeoutMs: 90000,
        waitMs: 2000,
      },
      120000
    );
    const sent = Boolean(result?.data?.sent);
    const hasImages = Array.isArray(result?.data?.images) && result.data.images.length > 0;
    const hasResponse =
      typeof result?.data?.response === 'string' && result.data.response.length > 0;
    // Consider it a pass if we sent the prompt and got either images or a response
    const ok = Boolean(result?.success) && sent && (hasImages || hasResponse);
    results.push({
      name: 'generate_image (penguin)',
      passed: ok,
      details: hasImages
        ? `Generated ${result.data.images.length} image(s)`
        : hasResponse
          ? result.data.response.substring(0, 150)
          : 'No response',
    });
    console.log(ok ? '✅ PASSED' : '❌ FAILED');
    if (hasImages) {
      console.log(`   Generated ${result.data.images.length} image(s)`);
      result.data.images.forEach((url: string, i: number) => {
        console.log(`   Image ${i + 1}: ${url.substring(0, 80)}...`);
      });
    } else if (hasResponse) {
      console.log(`   Response: "${result.data.response.substring(0, 150)}..."`);
    }
  } catch (error) {
    console.error('❌ FAILED:', error);
    results.push({ name: 'generate_image (penguin)', passed: false, details: String(error) });
  }

  // Test 4: Attach blue square image and ask what it sees
  console.log('\n' + '─'.repeat(60));
  console.log('📝 Test 4: Attach blue square image and ask what it sees');
  console.log('─'.repeat(60));
  try {
    const imagePath = join(__dirname, 'test_blue_square.png');
    console.log(`   Image: ${imagePath}`);
    console.log('   Prompt: "What do you see in this image? Describe it briefly."');

    const result = await invokeGemini(
      {
        action: 'attach_image',
        imagePath,
        prompt: 'What do you see in this image? Describe it briefly.',
        waitForResponse: true,
        responseTimeoutMs: 30000,
        waitMs: 2000,
      },
      60000
    );

    const attached = Boolean(result?.data?.attached);
    const promptSent = Boolean(result?.data?.promptSent);
    const hasResponse =
      typeof result?.data?.response === 'string' && result.data.response.length > 0;
    // Check if response mentions blue or square
    const mentionsBlue = hasResponse && result.data.response.toLowerCase().includes('blue');
    const mentionsSquare = hasResponse && result.data.response.toLowerCase().includes('square');

    const ok = Boolean(result?.success) && attached && hasResponse;
    results.push({
      name: 'attach_image (blue square)',
      passed: ok,
      details: hasResponse
        ? `Response: ${result.data.response.substring(0, 150)}${mentionsBlue ? ' (mentions blue!)' : ''}${mentionsSquare ? ' (mentions square!)' : ''}`
        : attached
          ? 'Image attached but no response'
          : 'Failed to attach image',
    });
    console.log(ok ? '✅ PASSED' : '❌ FAILED');
    console.log(
      `   Attached: ${attached ? 'Yes' : 'No'} (method: ${result?.data?.method || 'unknown'})`
    );
    console.log(`   Prompt sent: ${promptSent ? 'Yes' : 'No'}`);
    if (hasResponse) {
      console.log(`   Response: "${result.data.response.substring(0, 200)}..."`);
      if (mentionsBlue) console.log('   ✓ Gemini recognized blue color!');
      if (mentionsSquare) console.log('   ✓ Gemini recognized square shape!');
    }
  } catch (error) {
    console.error('❌ FAILED:', error);
    results.push({ name: 'attach_image (blue square)', passed: false, details: String(error) });
  }

  // Summary
  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('\n' + '='.repeat(60));
  console.log('📊 TEST SUMMARY');
  console.log('='.repeat(60));
  for (const r of results) {
    console.log(`${r.passed ? '✅' : '❌'} ${r.name}`);
    if (r.details) {
      const detailLines = r.details.split('\n');
      detailLines.forEach(line => console.log(`   ${line}`));
    }
  }
  console.log('─'.repeat(60));
  console.log(`   Result: ${passed}/${total} tests passed`);
  console.log('='.repeat(60));

  if (passed < total) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
