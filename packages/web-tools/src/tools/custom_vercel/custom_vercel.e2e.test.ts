/**
 * E2E tests for custom_vercel (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_vercel/custom_vercel.e2e.test.ts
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

async function invokeVercel(payload: Record<string, unknown>, timeoutMs = 60000) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_vercel', payload },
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

async function main() {
  console.log('🧪 custom_vercel E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  // Test 1: open (dashboard)
  try {
    const result = await invokeVercel({ action: 'open', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  // Test 2: new_project
  try {
    const result = await invokeVercel({ action: 'new_project', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'new_project', passed: ok });
    console.log(ok ? '✅ new_project' : '❌ new_project');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ new_project threw:', error);
    results.push({ name: 'new_project', passed: false });
  }

  // Test 3: view_projects
  try {
    const result = await invokeVercel({ action: 'view_projects', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_projects', passed: ok });
    console.log(ok ? '✅ view_projects' : '❌ view_projects');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_projects threw:', error);
    results.push({ name: 'view_projects', passed: false });
  }

  // Test 4: open_link (open a known Vercel URL)
  try {
    const result = await invokeVercel({ action: 'open_link', url: 'https://vercel.com/docs', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'open_link', passed: ok });
    console.log(ok ? '✅ open_link' : '❌ open_link');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ open_link threw:', error);
    results.push({ name: 'open_link', passed: false });
  }

  // Test 5: deploy (opens terminal and runs vercel CLI - may fail if CLI not installed or no project)
  try {
    const result = await invokeVercel({ action: 'deploy', waitMs: 0 }, 120000);
    // The deploy action should at least open a terminal and attempt the command.
    // success may be false if vercel CLI is not installed, but terminalWindowId should exist.
    const ok = typeof result?.terminalWindowId === 'string';
    results.push({ name: 'deploy (terminal opens)', passed: ok });
    console.log(ok ? '✅ deploy (terminal opens)' : '❌ deploy (terminal opens)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ deploy threw:', error);
    results.push({ name: 'deploy (terminal opens)', passed: false });
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  console.log(`Result: ${passed}/${total} tests passed`);
  process.exitCode = passed === total ? 0 : 1;
}

main().catch(error => {
  console.error('❌ Test run failed:', error);
  process.exit(1);
});
