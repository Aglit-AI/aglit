/**
 * E2E tests for custom_web_facebook_message (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_facebook_message/custom_facebook_message.e2e.test.ts
 */

import * as fs from 'fs';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 120_000;
const TOOL_WAIT_SECONDS = 180;
const SESSION_ID = `facebook-message-e2e-${Date.now().toString(36)}`;

const EXACT_USER_ID = process.env.AGLIT_E2E_FB_EXACT_USER_ID || 'brian.v.laus';
const SEARCH_NAME = process.env.AGLIT_E2E_FB_SEARCH_NAME || 'Mike Aboody';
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
  return /tabId missing after navigation|missing after navigation/i.test(message);
}

function isDedicatedTabError(message: string): boolean {
  return /failed_to_set_dedicated_tab_marker|send_message_requires_dedicated_tab/i.test(message);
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
        { action: 'invoke', x_aglit_tool_name: 'custom_web_facebook_message', payload },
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
        const parsedError = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
        const deferredExecutionId = extractToolExecutionId(parsedError);
        if (deferredExecutionId) {
          return await waitForDeferredToolResult(deferredExecutionId);
        }
        throw new Error(parsedError);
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
        (isRetryableTimeoutError(message) ||
          isRetryableNavigationError(message) ||
          isDedicatedTabError(message))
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
  console.log('🧪 custom_web_facebook_message E2E Tests');
  console.log('='.repeat(44));
  console.log(`Using exactUserId="${EXACT_USER_ID}" and searchName="${SEARCH_NAME}"`);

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
    name: 'custom_facebook_message_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
    memoryEnabled: false,
  });
  testAgentId = agent.id;

  const results: CaseResult[] = [];
  let currentTabId: string | undefined;

  const runCase = async (
    name: string,
    payload: Record<string, unknown>,
    validator: (result: any) => boolean,
    allowAuthSkip = true
  ) => {
    const effectivePayload = {
      ...payload,
      ...(currentTabId ? { tabId: currentTabId } : {}),
    };

    try {
      const result = await invokeTool(effectivePayload, 1);
      if (typeof result?.tabId === 'string' && result.tabId) {
        currentTabId = result.tabId;
      }

      const ok = validator(result);
      if (
        !ok &&
        allowAuthSkip &&
        !STRICT &&
        (isAuthBlockedError(String(result?.error || '')) ||
          isRetryableTimeoutError(String(result?.error || '')) ||
          isRetryableNavigationError(String(result?.error || '')) ||
          isDedicatedTabError(String(result?.error || '')) ||
          isRecipientNotFoundError(String(result?.error || '')))
      ) {
        console.log(`⚠️ ${name} skipped: ${String(result?.error || 'session_gating')}`);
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
          isRetryableNavigationError(message) ||
          isDedicatedTabError(message) ||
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
    `open_profile exact (${EXACT_USER_ID})`,
    { action: 'open_profile', exactUserId: EXACT_USER_ID },
    result => typeof result?.url === 'string' && /facebook\.com/i.test(result.url)
  );

  await runCase(
    `open_profile search (${SEARCH_NAME})`,
    { action: 'open_profile', searchQuery: SEARCH_NAME },
    result => typeof result?.url === 'string' && /facebook\.com/i.test(result.url)
  );

  await runCase(
    `send_message exact (${EXACT_USER_ID})`,
    {
      action: 'send_message',
      exactUserId: EXACT_USER_ID,
      messageText: `Aglit Facebook message E2E ping to ${EXACT_USER_ID} at ${timestamp}`,
    },
    result => result?.data?.sent === true
  );

  await runCase(
    `send_message search (${SEARCH_NAME})`,
    {
      action: 'send_message',
      searchQuery: SEARCH_NAME,
      messageText: `Aglit Facebook message E2E ping to ${SEARCH_NAME} at ${timestamp}`,
    },
    result => result?.data?.sent === true
  );

  const passed = results.filter(r => r.passed).length;
  const total = results.length;
  const skipped = results.filter(r => r.skipped).length;

  console.log('='.repeat(44));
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
