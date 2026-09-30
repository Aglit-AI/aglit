/**
 * Chat E2E repro for Meshy create flow.
 *
 * This validates that chat-driven automation calls custom_web_meshy_ai with
 * create action (not just list_assets) and captures diagnostics when it
 * remains on assets/workspace pages.
 *
 * Prerequisites:
 *   - Desktop dev server running (pnpm run dev or pnpm run dev:desktop-only)
 *   - Meshy custom tool available in the local custom-tool registry
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-meshy-chat.e2e.test.ts --runInBand
 */

import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 6 * 60 * 1000;
const PROVIDER = (process.env.MESHY_CHAT_E2E_PROVIDER || 'codex').trim().toLowerCase();
const TARGET_AGENT_ID = (process.env.MESHY_CHAT_E2E_AGENT_ID || '').trim();
const REQUESTED_IMAGE_PATH_RAW = (process.env.MESHY_CHAT_E2E_IMAGE_PATH || '').trim();
const IMAGE_PATH = REQUESTED_IMAGE_PATH_RAW ? path.resolve(REQUESTED_IMAGE_PATH_RAW) : '';
const USER_REQUEST = (
  process.env.MESHY_CHAT_E2E_USER_REQUEST || 'Turn this bear into a printable 3D model.'
).trim();
const RUN_GENERATION =
  String(process.env.MESHY_CHAT_E2E_RUN_GENERATION || '')
    .trim()
    .toLowerCase() === '1' ||
  String(process.env.MESHY_CHAT_E2E_RUN_GENERATION || '')
    .trim()
    .toLowerCase() === 'true';
const INVOCATION_WAIT_MS = 2 * 60 * 1000;
const INVOCATION_POLL_MS = 2500;

type ChatToolExecution = {
  id?: string;
  toolName: string;
  arguments?: Record<string, any>;
  result?: Record<string, any>;
  isError?: boolean;
  timestamp?: string;
};

function parseJsonIfPossible(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function extractFirstTextContent(result: Record<string, any> | undefined): string | null {
  if (!result) {
    return null;
  }
  const content = result.content;
  if (!Array.isArray(content)) {
    return null;
  }
  const chunk = content.find(
    (entry: any) => entry?.type === 'text' && typeof entry?.text === 'string'
  );
  return typeof chunk?.text === 'string' ? chunk.text : null;
}

function normalizeMeshyInvokeResult(execution: ChatToolExecution): {
  output: Record<string, any> | null;
  raw: unknown;
} {
  const rawResult = execution.result;
  if (!rawResult || typeof rawResult !== 'object') {
    return { output: null, raw: rawResult };
  }

  const text = extractFirstTextContent(rawResult);
  const parsedTop = parseJsonIfPossible(text ?? rawResult);
  const topObject =
    parsedTop && typeof parsedTop === 'object' ? (parsedTop as Record<string, any>) : null;
  if (!topObject) {
    return { output: null, raw: parsedTop };
  }

  const nested = parseJsonIfPossible(topObject.result);
  const nestedObject =
    nested && typeof nested === 'object' ? (nested as Record<string, any>) : undefined;

  if (nestedObject) {
    return { output: nestedObject, raw: topObject };
  }

  return { output: topObject, raw: topObject };
}

function isMeshyLoginOrOnboardingBlock(output: Record<string, any> | null): boolean {
  const errorText = String(output?.error || '').toLowerCase();
  return (
    errorText.includes('meshy login required') ||
    errorText.includes('blocked on account completion') ||
    errorText.includes('onboarding')
  );
}

function looksLikeAssetsOrWorkspaceOnly(url: string): boolean {
  const lower = url.toLowerCase();
  const isAssetsOrWorkspace = lower.includes('/assets') || lower.includes('/workspace');
  const isCreateSurface =
    lower.includes('/image-to-3d') || lower.includes('genmode-img3d') || lower.includes('/tools/');
  return isAssetsOrWorkspace && !isCreateSurface;
}

describe('Meshy chat create flow E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId = '';
  let testAgent: { id: string; name: string } | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    if (TARGET_AGENT_ID) {
      agentId = TARGET_AGENT_ID;
      return;
    }

    testAgent = await harness.createTestAgent({
      name: 'meshy-chat-e2e-agent',
      provider: PROVIDER as any,
      toolIds: ['p1_chat', 'p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
      hidden: true,
    });
    agentId = testAgent.id;
  }, 60000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'routes chat to custom_web_meshy_ai create action and reports assets-page regressions',
    async () => {
      if (!serverAvailable || !agentId) {
        return;
      }

      if (!RUN_GENERATION) {
        console.log(
          '⚠️ Skipping Meshy generation E2E. Set MESHY_CHAT_E2E_RUN_GENERATION=1 to run the credit-consuming flow.'
        );
        return;
      }
      if (!IMAGE_PATH) {
        throw new Error(
          'MESHY_CHAT_E2E_IMAGE_PATH is required for generation runs (no default fallback).'
        );
      }

      const prompt = [
        `User request: ${USER_REQUEST}`,
        'Use p1_custom to invoke custom_web_meshy_ai right now.',
        'Payload requirements:',
        '- action: create_3d_from_image',
        `- imageFilePath: ${JSON.stringify(IMAGE_PATH)}`,
        '- mode: start',
        '- waitMs: 0',
        '- returnView: false',
        'Do not call list_assets as the primary action.',
        'Execute it now.',
        'Return exactly what the tool returns.',
      ].join('\n');

      const sendResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: prompt,
          agent_id: agentId,
          provider: PROVIDER,
          enable_agent_mode: true,
          hidden: true,
          await_response: false,
        },
        agentId,
        {
          sessionId: null,
          timeout: 30000,
          reason: 'Test: chat-driven Meshy create flow',
        }
      );

      if (!sendResult.success) {
        if (harness.looksLikeProviderMisconfiguration(sendResult)) {
          console.log('⚠️ Provider unavailable/misconfigured; skipping Meshy chat assertions.');
          return;
        }
        throw new Error(sendResult.error || sendResult.response || 'p1_chat send_message failed');
      }

      const sessionId =
        sendResult.sessionId ||
        (sendResult.rawResult?._meta?.sessionId as string | undefined) ||
        (sendResult.rawResult?._meta?.result?.sessionId as string | undefined);
      if (!sessionId) {
        throw new Error('p1_chat send_message succeeded but returned no sessionId.');
      }

      let chat = await harness.getChat(sessionId, { agentId });

      const waitStart = Date.now();
      while (Date.now() - waitStart < INVOCATION_WAIT_MS) {
        const executions = (chat.conversation.toolExecutions || []) as ChatToolExecution[];

        const hasMeshyInvoke = executions.some(
          exec =>
            exec.toolName === 'p1_custom' &&
            exec.arguments?.action === 'invoke' &&
            exec.arguments?.x_aglit_tool_name === 'custom_web_meshy_ai'
        );

        if (hasMeshyInvoke) {
          break;
        }

        await new Promise(resolve => setTimeout(resolve, INVOCATION_POLL_MS));
        chat = await harness.getChat(sessionId, { agentId });
      }

      const executions = (chat.conversation.toolExecutions || []) as ChatToolExecution[];
      const meshyInvocations = executions.filter(
        exec =>
          exec.toolName === 'p1_custom' &&
          exec.arguments?.action === 'invoke' &&
          exec.arguments?.x_aglit_tool_name === 'custom_web_meshy_ai'
      );

      if (meshyInvocations.length === 0) {
        throw new Error(
          `Timed out waiting for custom_web_meshy_ai invoke. toolExecutions=${executions.length}`
        );
      }

      const createInvocation = meshyInvocations.find(
        exec => exec.arguments?.payload?.action === 'create_3d_from_image'
      );

      const invokedActions = meshyInvocations
        .map(exec => String(exec.arguments?.payload?.action || 'unknown'))
        .join(', ');

      expect(createInvocation).toBeDefined();
      if (!createInvocation) {
        throw new Error(
          `Expected create_3d_from_image invoke. Observed actions: ${invokedActions}`
        );
      }

      const parsed = normalizeMeshyInvokeResult(createInvocation);
      const output = parsed.output;
      const finalUrl = String(output?.url || output?.data?.url || '').trim();
      const errorText = String(output?.error || '').trim();
      const createAction = String(output?.action || output?.data?.action || '').trim();

      console.log(
        '[MeshyChatE2E] Diagnostics:',
        JSON.stringify(
          {
            invokeActions: invokedActions,
            createAction,
            finalUrl,
            error: errorText || null,
          },
          null,
          2
        )
      );

      expect(createAction === '' || createAction === 'create_3d_from_image').toBe(true);

      if (isMeshyLoginOrOnboardingBlock(output)) {
        console.log(
          '⚠️ Meshy login/onboarding required in current browser profile; invocation path validated.'
        );
        return;
      }

      const inputMissingError = errorText
        .toLowerCase()
        .includes('could not find an <input type="file">');
      const stuckOnAssets = looksLikeAssetsOrWorkspaceOnly(finalUrl);
      if (inputMissingError && stuckOnAssets) {
        throw new Error(
          `Meshy create flow appears stuck on assets/workspace page. finalUrl=${finalUrl} error=${errorText}`
        );
      }
    },
    TEST_TIMEOUT_MS
  );
});
