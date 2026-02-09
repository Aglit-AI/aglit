/**
 * Root Agent hero phrase audit runner (deep links).
 *
 * Runs the first 9 hero phrases one-at-a-time, prints the resulting session deep links,
 * and attempts to open them so you can audit results in the desktop app.
 *
 * Run with:
 *   SERVER_PORT=49117 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/agent/system/root-agent.hero-phrases.deeplink.e2e.test.ts \
 *     --runInBand
 *
 * Optional:
 *   AGLIT_APP_SCHEME=aglit-ai-dev  (if your dev build registers aglit-ai-dev://)
 */

import { execFileSync } from 'node:child_process';

import { APP_SCHEME } from '../../../config/app-scheme';
import { ROOT_AGENT_EXAMPLE_PHRASES, ROOT_AGENT_ID } from './root-agent';
import { executeTool } from '@aglit-ai/sdk';
import type { ToolInput, TypedToolId } from '@aglit-ai/types';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;

interface ExecuteToolOptions {
  sessionId?: string;
  reason?: string;
}

interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

const HERO_PHRASES = ROOT_AGENT_EXAMPLE_PHRASES.filter(p => p.tags?.includes('hero')).slice(0, 9);

jest.setTimeout(10 * 60 * 1000);

describe('Root Agent hero phrases (deep link audit)', () => {
  let serverAvailable = false;

  beforeAll(async () => {
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Dev server not reachable - hero flow test will be skipped.');
      console.log('   Start the desktop app with: pnpm run dev');
    }
  }, 20000);

  it('runs 9 hero phrases sequentially and opens deep links', async () => {
    if (!serverAvailable) {
      console.log('⏭️ Skipping - server unavailable');
      return;
    }

    if (HERO_PHRASES.length !== 9) {
      throw new Error(`Expected 9 hero phrases (first 9), got ${HERO_PHRASES.length}`);
    }

    const results: Array<{
      index: number;
      phrase: string;
      sessionId?: string;
      deepLink?: string;
      error?: string;
    }> = [];

    for (let i = 0; i < HERO_PHRASES.length; i++) {
      const heroPhrase = HERO_PHRASES[i];
      const phrase = heroPhrase.phrase;
      const title = truncatePhrase(phrase);

      const toolResult = await executeToolAPI(
        'p1_chat',
        {
          action: 'send_message',
          message: phrase,
          agent_id: ROOT_AGENT_ID,
          enable_agent_mode: true,
          await_response: true,
          context: `Hero deep-link audit phrase ${i + 1} (${title})`,
        },
        ROOT_AGENT_ID,
        { reason: `Hero deep-link audit: ${title}` }
      );

      const returnedSessionId: string | undefined =
        (toolResult.rawResult?._meta?.sessionId as string | undefined) || toolResult.sessionId;

      const deepLink = returnedSessionId
        ? `${APP_SCHEME}://session/${ROOT_AGENT_ID}/${returnedSessionId}`
        : undefined;

      results.push({
        index: i + 1,
        phrase,
        sessionId: returnedSessionId,
        deepLink,
        error: toolResult.success ? undefined : (toolResult.error ?? toolResult.response),
      });

      // Keep going to generate as many audit sessions as possible.
      if (!toolResult.success) {
        console.log(`❌ [${i + 1}/9] Failed: ${title}`);
        continue;
      }

      if (!returnedSessionId) {
        console.log(`❌ [${i + 1}/9] Missing sessionId: ${title}`);
        continue;
      }

      console.log(`✅ [${i + 1}/9] Session: ${returnedSessionId}`);
      console.log(`   Deep link: ${deepLink}`);
    }

    // Print a compact list at the end for copy/paste.
    console.log('\n📌 Hero phrase audit deep links (copy/paste):');
    for (const r of results) {
      const prefix = r.deepLink ? 'OK' : 'ERR';
      console.log(`[${prefix}] ${String(r.index).padStart(2, '0')}: ${r.deepLink ?? '(no link)'}`);
    }

    // Attempt to open the deep links to make auditing faster.
    // Skip on CI or when explicitly disabled.
    if (shouldAutoOpenDeepLinks()) {
      console.log('\n🧭 Opening deep links...');
      for (const r of results) {
        if (!r.deepLink) continue;
        await openDeepLink(r.deepLink);
        await sleep(400);
      }
    } else {
      console.log('\n🧭 Auto-open skipped (CI or AGLIT_E2E_OPEN_DEEPLINKS=0).');
    }

    const failures = results.filter(r => r.error || !r.sessionId);
    if (failures.length > 0) {
      const message = failures
        .map(f => `#${f.index}: ${truncatePhrase(f.phrase)} => ${f.error ?? 'missing sessionId'}`)
        .join('\n');
      throw new Error(`One or more hero phrases failed:\n${message}`);
    }
  });
});

async function executeToolAPI<T extends TypedToolId>(
  toolName: T,
  args: ToolInput<T>,
  agentId: string,
  options?: ExecuteToolOptions
): Promise<ToolExecutionResult> {
  const sessionId = options?.sessionId;

  try {
    const argsWithReason = {
      ...(args as Record<string, unknown>),
      x_aglit_ai_tool_reason: options?.reason ?? `E2E Test: ${toolName}`,
    };

    const { data: payload, response } = await executeTool({
      agentId,
      request: {
        params: {
          name: toolName,
          arguments: {
            ...argsWithReason,
          },
        },
        ...(sessionId ? { _meta: { sessionId } } : {}),
      },
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    if (payload?.error) {
      return {
        success: false,
        response: '',
        error: payload.error.message || JSON.stringify(payload.error),
      };
    }

    const toolResult = payload?.result ?? payload;
    const content = toolResult?.content;
    let text = '';

    if (Array.isArray(content)) {
      text = content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    } else if (typeof toolResult?.text === 'string') {
      text = toolResult.text;
    } else if (typeof content === 'string') {
      text = content;
    }

    const isError = toolResult?.isError === true;
    const returnedSessionId: string | undefined =
      (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

    return {
      success: !isError,
      response: text,
      error: isError ? text : undefined,
      rawResult: toolResult,
      sessionId: returnedSessionId,
    };
  } catch (error: any) {
    return { success: false, response: '', error: error?.message ?? String(error) };
  }
}

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

function truncatePhrase(phrase: string, maxLength = 80): string {
  return phrase.length > maxLength ? `${phrase.slice(0, maxLength - 1)}…` : phrase;
}

function shouldAutoOpenDeepLinks(): boolean {
  if (process.env.AGLIT_E2E_OPEN_DEEPLINKS === '0') return false;
  if (process.env.CI) return false;
  return true;
}

async function openDeepLink(url: string): Promise<void> {
  try {
    const platform = process.platform;
    if (platform === 'darwin') {
      execFileSync('open', [url], { stdio: 'ignore' });
      return;
    }
    if (platform === 'win32') {
      execFileSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
      return;
    }
    execFileSync('xdg-open', [url], { stdio: 'ignore' });
  } catch (error) {
    console.warn(`⚠️ Failed to open deep link: ${url}`);
    console.warn(error);
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}
