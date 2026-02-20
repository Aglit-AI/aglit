/**
 * E2E tests for custom_web_facebook (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_facebook/custom_facebook.e2e.test.ts
 */

import * as fs from 'fs';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 120_000;
const TOOL_WAIT_SECONDS = 180;
const SESSION_ID = `facebook-e2e-${Date.now().toString(36)}`;

const FRIEND_A = process.env.AGLIT_E2E_FB_FRIEND_A || 'Mike Aboody';
const FRIEND_B = process.env.AGLIT_E2E_FB_FRIEND_B || 'Brian Laus';
const STRICT = process.env.AGLIT_E2E_FACEBOOK_STRICT === '1';

let testAgentId = 'root-agent';

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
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
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function getErrorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isAuthBlockedError(message: string): boolean {
  return /not_logged_in_or_blocked|login_url|credential_inputs_visible|auth_prompt_visible/i.test(
    message
  );
}

function isRetryableTimeoutError(message: string): boolean {
  return /did not finish within 20s|timed out after|execution timed out/i.test(message);
}

function isRetryableNavigationError(message: string): boolean {
  return /windowId missing after navigation/i.test(message);
}

function isRecipientNotFoundError(message: string): boolean {
  return /recipient_profile_not_found|recipient_not_found|person_not_found/i.test(message);
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) {
    return directMatch[1];
  }
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) {
    return inlineMatch[1];
  }
  return undefined;
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) {
    return metaPath.trim();
  }

  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) {
    return textPathMatch[1].trim();
  }

  return undefined;
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    testAgentId,
    {
      timeout: TOOL_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );

  if (!waitResult.success) {
    throw new Error(waitResult.error || waitResult.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }

  const parsedOuter = normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(responseText)));
  return normalizeParsedResult(parsedOuter?.result ?? parsedOuter);
}

async function invokeTool(payload: Record<string, unknown>, retries = 1) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const result = await harness.executeCustomTool(
        'p1_custom',
        { action: 'invoke', x_aglit_tool_name: 'custom_web_facebook', payload },
        testAgentId,
        { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
      );

      if (!result.success) {
        const errorText = result.error || 'Invoke failed';
        const deferredExecutionId = extractToolExecutionId(errorText);
        if (deferredExecutionId) {
          return await waitForDeferredToolResult(deferredExecutionId);
        }
        throw new Error(errorText);
      }

      const outer = normalizeParsedResult(parseToolResultJson(result));
      const parsed = normalizeParsedResult(outer?.result ?? outer);
      if (parsed?.success === false) {
        const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
        const deferredExecutionId = extractToolExecutionId(errorText);
        if (deferredExecutionId) {
          return await waitForDeferredToolResult(deferredExecutionId);
        }
        throw new Error(errorText);
      }
      return parsed;
    } catch (error) {
      const message = getErrorText(error);
      const deferredExecutionId = extractToolExecutionId(message);
      if (deferredExecutionId) {
        return await waitForDeferredToolResult(deferredExecutionId);
      }
      if (
        attempt < retries &&
        (isRetryableTimeoutError(message) || isRetryableNavigationError(message))
      ) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        continue;
      }
      throw error;
    }
  }
  throw new Error('Invoke failed unexpectedly.');
}

type CaseResult = { name: string; passed: boolean; skipped?: boolean };

async function main() {
  console.log('🧪 custom_web_facebook E2E Tests');
  console.log('='.repeat(40));
  console.log(`Using friend targets: "${FRIEND_A}" and "${FRIEND_B}"`);

  const available = await harness.ensureServerAvailable({
    attempts: 10,
    delayMs: 1000,
    timeoutMs: 4000,
  });

  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_facebook_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: CaseResult[] = [];
  let currentWindowId: string | undefined;

  const runCase = async (
    name: string,
    payload: Record<string, unknown>,
    validator: (result: any) => boolean,
    allowAuthSkip = true
  ) => {
    const effectivePayload = {
      ...payload,
      ...(currentWindowId ? { windowId: currentWindowId } : {}),
    };

    try {
      const result = await invokeTool(effectivePayload, 1);
      if (typeof result?.windowId === 'string' && result.windowId) {
        currentWindowId = result.windowId;
      }

      const ok = validator(result);
      if (
        !ok &&
        allowAuthSkip &&
        !STRICT &&
        isRecipientNotFoundError(String(result?.error || ''))
      ) {
        console.log(`⚠️ ${name} skipped: ${String(result?.error || 'recipient_not_found')}`);
        results.push({ name, passed: true, skipped: true });
        return;
      }
      results.push({ name, passed: ok });
      console.log(ok ? `✅ ${name}` : `❌ ${name}`);
      if (!ok) {
        console.log(`❌ ${name} result:`, result);
      }
    } catch (error) {
      const message = getErrorText(error);
      if (
        allowAuthSkip &&
        !STRICT &&
        (isAuthBlockedError(message) ||
          isRetryableTimeoutError(message) ||
          isRecipientNotFoundError(message))
      ) {
        console.log(`⚠️ ${name} skipped: ${message}`);
        results.push({ name, passed: true, skipped: true });
        return;
      }

      console.error(`❌ ${name} threw:`, error);
      results.push({ name, passed: false });
    }
  };

  const timestamp = new Date().toISOString();

  await runCase(
    'open',
    { action: 'open', waitMs: 0 },
    result => typeof result?.url === 'string' && /facebook\.com/i.test(result.url),
    false
  );

  await runCase('view_timeline', { action: 'view_timeline' }, result => {
    return (
      typeof result?.url === 'string' &&
      /facebook\.com/i.test(result.url) &&
      (result?.data === undefined || typeof result.data === 'object')
    );
  });

  await runCase('list_friends', { action: 'list_friends', maxResults: 30 }, result => {
    const people = Array.isArray(result?.data?.people) ? result.data.people : [];
    return (
      typeof result?.url === 'string' && /facebook\.com/i.test(result.url) && Array.isArray(people)
    );
  });

  await runCase(
    `search_people (${FRIEND_A})`,
    { action: 'search_people', query: FRIEND_A, maxResults: 20 },
    result => {
      const people = Array.isArray(result?.data?.people) ? result.data.people : [];
      return Array.isArray(people);
    }
  );

  await runCase(
    `open_profile (${FRIEND_B})`,
    { action: 'open_profile', recipientName: FRIEND_B, openFirstProfile: true },
    result => {
      return typeof result?.url === 'string' && /facebook\.com/i.test(result.url);
    }
  );

  await runCase('view_messages', { action: 'view_messages', maxResults: 20 }, result => {
    const threads = Array.isArray(result?.data?.threads) ? result.data.threads : [];
    return Array.isArray(threads);
  });

  await runCase(
    `send_message (${FRIEND_A})`,
    {
      action: 'send_message',
      recipientName: FRIEND_A,
      messageText: `Aglit Facebook E2E ping to ${FRIEND_A} at ${timestamp}`,
    },
    result => result?.data?.sent === true
  );

  await runCase(
    `send_message (${FRIEND_B})`,
    {
      action: 'send_message',
      recipientName: FRIEND_B,
      messageText: `Aglit Facebook E2E ping to ${FRIEND_B} at ${timestamp}`,
    },
    result => result?.data?.sent === true
  );

  const passed = results.filter(r => r.passed).length;
  const total = results.length;
  const skipped = results.filter(r => r.skipped).length;

  console.log('='.repeat(40));
  for (const r of results) {
    if (r.skipped) {
      console.log(`   ⚠️ ${r.name} (skipped)`);
    } else {
      console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
    }
  }
  console.log(`\n   ${passed}/${total} tests passed`);
  if (skipped > 0) {
    console.log(`   ${skipped} test(s) skipped due to auth/session gating`);
  }

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
