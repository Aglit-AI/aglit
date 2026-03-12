/**
 * Focused E2E smoke for custom_web_suno submit behavior.
 *
 * Goal: verify the tool actually populates the create form and presses
 * Suno's real submit button instead of a workspace-management button.
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_suno/custom_suno_submit_only.e2e.test.ts
 *
 * Optional:
 *   SUNO_WINDOW_ID=<existing logged-in Suno window id>
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from '../shared/e2e-tab-cleanup.js';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 90_000;
const TOOL_WAIT_SECONDS = 300;
const DEFERRED_WAIT_MAX_ATTEMPTS = 4;
const DEFERRED_WAIT_RETRY_DELAY_MS = 5000;
const TRANSIENT_INVOKE_MAX_RETRIES = 2;
const TRANSIENT_INVOKE_RETRY_DELAY_MS = 1200;
const SESSION_ID = `custom-suno-submit-only-e2e-${Date.now().toString(36)}`;
const tabCleanupTracker = createBrowserTabCleanupTracker();
const ROOT_AGENT_ID = 'root-agent';
let testAgentId = ROOT_AGENT_ID;

async function cleanupHarness(): Promise<void> {
  await cleanupTrackedBrowserTabs({
    harness,
    tracker: tabCleanupTracker,
    agentId: testAgentId,
    sessionId: SESSION_ID,
  });
  await harness.cleanup();
}

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseJsonPayload(text: string): any {
  const cleaned = stripExecutionIdSuffix(text).trim();
  const tryParse = (candidate: string): any | undefined => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };

  const direct = tryParse(cleaned);
  if (direct !== undefined) return direct;

  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj !== -1 && lastObj !== -1 && lastObj > firstObj) {
    const objectParsed = tryParse(cleaned.slice(firstObj, lastObj + 1));
    if (objectParsed !== undefined) return objectParsed;
  }

  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');
  if (firstArr !== -1 && lastArr !== -1 && lastArr > firstArr) {
    const arrayParsed = tryParse(cleaned.slice(firstArr, lastArr + 1));
    if (arrayParsed !== undefined) return arrayParsed;
  }

  throw new SyntaxError(`Unable to parse JSON payload: ${cleaned.slice(0, 160)}`);
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = parseJsonPayload(textToParse);
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return parseJsonPayload(trimmed);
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
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n.*Full output:[^\n]*\s*$/,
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

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

async function invokeTool(agentId: string, payload: Record<string, unknown>) {
  const invokeOnce = async (): Promise<any> => {
    const result = await harness.executeCustomTool(
      'p1_custom',
      { action: 'invoke', x_aglit_tool_name: 'custom_web_suno', payload },
      agentId,
      { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
    );

    if (!result.success) {
      const errorText = result.error || 'Invoke failed';
      const deferredExecutionId = extractToolExecutionId(errorText);
      if (deferredExecutionId) {
        const deferredResult = await waitForDeferredToolResult(agentId, deferredExecutionId);
        trackBrowserResult(tabCleanupTracker, deferredResult);
        return deferredResult;
      }
      throw new Error(errorText);
    }

    const deferredExecutionIdFromResponse = extractToolExecutionId(result.response || '');
    if (deferredExecutionIdFromResponse) {
      const deferredResult = await waitForDeferredToolResult(
        agentId,
        deferredExecutionIdFromResponse
      );
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }

    const parsed = normalizeParsedResult(parseToolResultJson(result));
    const parsedResult = unwrapNestedResult(parsed);
    if (parsedResult?.success === false) {
      const errorText =
        typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
      throw new Error(errorText);
    }
    trackBrowserResult(tabCleanupTracker, result.rawResult);
    trackBrowserResult(tabCleanupTracker, parsed);
    trackBrowserResult(tabCleanupTracker, parsedResult);
    return parsedResult;
  };

  let lastError: unknown;
  for (let attempt = 1; attempt <= TRANSIENT_INVOKE_MAX_RETRIES + 1; attempt += 1) {
    try {
      return await invokeOnce();
    } catch (error) {
      lastError = error;
      const errorText = error instanceof Error ? error.message : String(error);
      if (!isTransientInvokeErrorText(errorText) || attempt > TRANSIENT_INVOKE_MAX_RETRIES) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, TRANSIENT_INVOKE_RETRY_DELAY_MS));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Invoke failed'));
}

function isLoginRequiredErrorText(errorText: string): boolean {
  const lower = (errorText || '').toLowerCase();
  return (
    lower.includes('not_logged_in_or_blocked') ||
    lower.includes('suno login required') ||
    lower.includes('login_button_visible') ||
    lower.includes('sign in')
  );
}

function isTransientInvokeErrorText(errorText: string): boolean {
  const lower = (errorText || '').toLowerCase();
  return (
    lower.includes('navigation did not resolve a target tab') ||
    lower.includes('browser windowid missing after navigation') ||
    lower.includes('no active browser session found for windowid') ||
    lower.includes('target tab not found') ||
    lower.includes('tab not found')
  );
}

function parseBooleanLike(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

function extractWindowIdFromResult(result: any): string | undefined {
  const direct =
    typeof result?.windowId === 'string' && result.windowId.trim().length > 0
      ? result.windowId.trim()
      : undefined;
  if (direct) return direct;
  const dataWindowId =
    typeof result?.data?.windowId === 'string' && result.data.windowId.trim().length > 0
      ? result.data.windowId.trim()
      : undefined;
  return dataWindowId;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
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

async function waitForDeferredToolResult(agentId: string, toolExecutionId: string): Promise<any> {
  let waitResult:
    | {
        success: boolean;
        error?: string;
        response: string;
        rawResult?: any;
      }
    | undefined;

  for (let attempt = 1; attempt <= DEFERRED_WAIT_MAX_ATTEMPTS; attempt += 1) {
    waitResult = await harness.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: TOOL_WAIT_SECONDS,
        tool_execution_id: toolExecutionId,
        poll_interval_ms: 1000,
      } as any,
      agentId,
      {
        timeout: TOOL_TIMEOUT_MS,
        sessionId: SESSION_ID,
        reason: `Wait for deferred custom tool execution ${toolExecutionId} (attempt ${attempt}/${DEFERRED_WAIT_MAX_ATTEMPTS})`,
      }
    );

    if (waitResult.success) {
      break;
    }

    const waitError = waitResult.error || waitResult.response || 'wait failed';
    const retryable =
      /deferred tool execution exceeded recovery timeout/i.test(waitError) ||
      /still running in the background/i.test(waitError);
    if (!retryable || attempt >= DEFERRED_WAIT_MAX_ATTEMPTS) {
      throw new Error(waitError);
    }
    await new Promise(resolve => setTimeout(resolve, DEFERRED_WAIT_RETRY_DELAY_MS));
  }

  if (!waitResult?.success) {
    throw new Error(waitResult?.error || waitResult?.response || 'wait failed');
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
  return unwrapNestedResult(responseText);
}

async function ensureSunoLogin(agentId: string, windowId?: string): Promise<void> {
  let activeWindowId = windowId && windowId.trim() ? windowId.trim() : undefined;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const loginPayload: Record<string, unknown> = {
      action: 'google_login_assist',
      continueUrl: 'https://suno.com/create',
      waitMs: 700,
      forceRelogin: false,
    };
    if (activeWindowId) {
      loginPayload.windowId = activeWindowId;
    }

    const loginResult = await invokeTool(agentId, loginPayload);
    if (typeof loginResult?.windowId === 'string' && loginResult.windowId.trim()) {
      activeWindowId = loginResult.windowId.trim();
    }
    const loginData =
      loginResult?.data && typeof loginResult.data === 'object' && !Array.isArray(loginResult.data)
        ? (loginResult.data as Record<string, unknown>)
        : {};
    const loggedOut = parseBooleanLike(loginData.loggedOut);
    const needsUserAction = parseBooleanLike(loginData.needsUserAction);
    const loginReason =
      typeof loginData.loginReason === 'string' ? loginData.loginReason : 'unknown_login_reason';

    if (!loggedOut && !needsUserAction) {
      return;
    }
    if (attempt >= 3) {
      throw new Error(
        `Suno login assist did not complete (loggedOut=${String(loggedOut)}, needsUserAction=${String(needsUserAction)}, reason=${loginReason}, attempts=${attempt}).`
      );
    }
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
}

function readResultData(result: any): Record<string, unknown> {
  if (result?.data && typeof result.data === 'object' && !Array.isArray(result.data)) {
    return result.data as Record<string, unknown>;
  }
  return {};
}

function isLoggedOutResult(result: any): boolean {
  const data = readResultData(result);
  return parseBooleanLike(data.loggedOut) || parseBooleanLike(data.needsLogin);
}

function readSubmitPayload(result: any): Record<string, unknown> {
  const data = result?.data;
  if (data && typeof data === 'object') {
    if (typeof (data as any).submitResult === 'string') {
      try {
        const parsed = JSON.parse((data as any).submitResult);
        if (parsed && typeof parsed === 'object') {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // fall through
      }
    }
    if ((data as any).submitResult && typeof (data as any).submitResult === 'object') {
      return (data as any).submitResult as Record<string, unknown>;
    }
    return data as Record<string, unknown>;
  }
  return {};
}

async function main() {
  console.log('custom_web_suno submit-only E2E');
  console.log('='.repeat(44));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('Server not available. Start with "pnpm run dev".');
    await cleanupHarness();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_suno_submit_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  try {
    let windowId = process.env.SUNO_WINDOW_ID?.trim();
    if (!windowId) {
      const openResult = await invokeTool(agent.id, {
        action: 'open',
        waitMs: 600,
      });
      const discoveredWindowId = extractWindowIdFromResult(openResult);
      if (discoveredWindowId) {
        windowId = discoveredWindowId;
      }
      if (isLoggedOutResult(openResult)) {
        await ensureSunoLogin(agent.id, windowId);
      }
    }

    const payload: Record<string, unknown> = {
      action: 'generate_song',
      title: `Sweet Potato Jam ${Date.now()}`,
      style: 'playful indie-folk, ukulele, handclaps, warm cozy vocals',
      prompt: `Potato submit regression check ${Date.now()}: turn this into a sweet potato singalong anthem`,
      lyrics:
        'Verse 1\nI was just a potato in the pantry light\nDreaming of a sweeter orange glow tonight\n\nChorus\nTurn me into a sweet potato, warm and bright\nDancing on a rainbow in the moonlight',
      waitMs: 800,
    };
    if (windowId) {
      payload.windowId = windowId;
    }

    let result = await invokeTool(agent.id, payload);
    const resultData =
      result?.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>)
        : undefined;
    const loginReason =
      typeof resultData?.loginReason === 'string' ? resultData.loginReason.toLowerCase() : '';
    const loginRequiredFromResult =
      resultData?.needsLogin === true ||
      resultData?.loggedOut === true ||
      loginReason.includes('login') ||
      loginReason.includes('sign in');
    if (loginRequiredFromResult) {
      await ensureSunoLogin(agent.id, windowId);
      result = await invokeTool(agent.id, payload);
    }

    const submit = readSubmitPayload(result);
    const submitted = submit.submitted === true;
    const promptSet = submit.promptSet === true;
    const lyricsSet = submit.lyricsSet === true;
    const styleSet = submit.styleSet === true;
    const titleSet = submit.titleSet === true;
    const badSubmitLabel =
      typeof submit.submitButtonText === 'string'
        ? /workspace/i.test(String(submit.submitButtonText))
        : false;

    if (!submitted) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error('Submit button was not clicked (submitted !== true).');
    }
    if (!promptSet || !lyricsSet || !styleSet || !titleSet) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error(
        `Expected prompt/lyrics/style/title to all be set but got prompt=${String(promptSet)} lyrics=${String(lyricsSet)} style=${String(styleSet)} title=${String(titleSet)}.`
      );
    }
    if (badSubmitLabel) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error(`Submit hit the wrong button: ${String(submit.submitButtonText)}`);
    }

    console.log(`submitted: ${String(submitted)}`);
    console.log(`promptSet: ${String(promptSet)}`);
    console.log(`lyricsSet: ${String(lyricsSet)}`);
    console.log(`styleSet: ${String(styleSet)}`);
    console.log(`titleSet: ${String(titleSet)}`);
    console.log(`submitButtonText: ${String(submit.submitButtonText || '')}`);
    console.log('submit-only regression check passed');

    await cleanupHarness();
    process.exit(0);
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    console.error('FAIL:', errorText);
    await cleanupHarness();
    process.exit(1);
  }
}

main().catch(async error => {
  console.error('Fatal:', error instanceof Error ? error.message : String(error));
  await cleanupHarness();
  process.exit(1);
});
