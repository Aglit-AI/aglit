/**
 * Integration tests for the Root Agent hero example phrases.
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/agent/system/tests/root-agent.test.ts --runInBand
 */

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

const HERO_PHRASES = ROOT_AGENT_EXAMPLE_PHRASES.filter(phrase => phrase.tags?.includes('hero'));

jest.setTimeout(180000);

describe('Root Agent hero example phrases', () => {
  let serverAvailable = false;

  beforeAll(async () => {
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Dev server not reachable - hero flow tests will be skipped.');
      console.log('   Start the desktop app with: pnpm run dev');
    }
  }, 20000);

  if (HERO_PHRASES.length === 0) {
    it('should have at least one hero phrase defined', () => {
      throw new Error('No hero example phrases found for root agent');
    });
    return;
  }

  HERO_PHRASES.forEach((heroPhrase, index) => {
    const title = truncatePhrase(heroPhrase.phrase);

    it(`[Hero ${index + 1}] ${title}`, async () => {
      if (!serverAvailable) {
        console.log(`⏭️ Skipping hero flow "${title}" - server unavailable`);
        return;
      }

      const result = await executeToolAPI(
        'p1_chat',
        {
          action: 'send_message',
          message: heroPhrase.phrase,
          agent_id: ROOT_AGENT_ID,
          enable_agent_mode: true,
          await_response: true,
          context: `Hero example phrase ${index + 1} (${title})`,
        },
        ROOT_AGENT_ID,
        { reason: `Hero flow: ${title}` }
      );

      if (!result.success) {
        console.log(`❌ Hero flow "${title}" failed: ${result.error ?? result.response}`);
      }

      expect(result.success).toBe(true);
      const returnedSessionId =
        (result.rawResult?._meta?.sessionId as string | undefined) || result.sessionId;
      expect(returnedSessionId).toBeTruthy();
      console.log(`   🧠 Session for "${title}" => ${returnedSessionId}`);
    }, 180000);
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
    return { success: false, response: '', error: error.message };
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
