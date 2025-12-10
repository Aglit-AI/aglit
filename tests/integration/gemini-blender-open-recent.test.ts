/**
 * Integration test that exercises Gemini 2.5 Flash on a Blender desktop workflow.
 *
 * The test spins up a Gemini-only agent and asks it to open Blender's most
 * recent file using a specific desktop-tool sequence:
 *   1. p1_desktop_open (launch Blender)
 *   2. p1_desktop_visual_analysis (locate File ▸ Open Recent)
 *   3. p1_desktop_click (activate Open Recent)
 *   4. p1_desktop_visual_analysis (inspect the recents menu)
 *   5. p1_desktop_click (pick any recent file entry)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS host with Blender installed in /Applications
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/gemini-blender-open-recent.test.ts --runInBand
 */

import * as fs from 'fs';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const GEMINI_MODEL = 'gemini-2.5-flash';
const TEST_AGENT_ID = 'test-gemini-blender';

const REQUIRED_TOOL_SEQUENCE = [
  'p1_desktop_open',
  'p1_desktop_visual_analysis',
  'p1_desktop_click',
  'p1_desktop_visual_analysis',
  'p1_desktop_click',
] as const;

const DESKTOP_TOOLS = [
  'p1_desktop_open',
  'p1_desktop_visual_analysis',
  'p1_desktop_click',
  'p1_desktop_view',
  'p1_desktop_get_displays',
] as const;

const OPEN_RECENT_INSTRUCTIONS = [
  'Open the most recent Blender file using ONLY desktop tools. Follow this exact order no matter what:',
  '1. Call p1_desktop_open (bundle org.blenderfoundation.blender, appName Blender) and wait for launch.',
  '2. Immediately run p1_desktop_visual_analysis asking explicitly for the File ▸ Open Recent control and request precise x,y coordinates to click.',
  '3. Use p1_desktop_click on the File ▸ Open Recent entry (even approximate coordinates are acceptable; narrate any uncertainty).',
  '4. Run p1_desktop_visual_analysis again to capture the Open Recent menu state so we know what files are available.',
  '5. Use p1_desktop_click to select any file in that menu.',
  'Always narrate each action briefly and continue through the list even if an earlier step fails. The goal is to exercise the tools in this order.',
].join('\n');

interface ToolExecution {
  id: string;
  toolName: string;
  status?: string;
  arguments?: Record<string, any>;
  result?: any;
}

interface ChatMessage {
  id: string;
  from: string;
  to?: string;
  content?: string;
  toolExecutions?: ToolExecution[];
}

interface ExecuteToolResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

async function deleteTestAgent(): Promise<void> {
  try {
    await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}`, { method: 'DELETE' });
  } catch {
    // Ignore cleanup errors
  }
}

async function ensureTestAgent(): Promise<boolean> {
  await deleteTestAgent();

  const toolContext = DESKTOP_TOOLS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );

  const agentConfig = {
    id: TEST_AGENT_ID,
    name: 'Gemini Blender Test Agent',
    shortDescription: 'Gemini 2.5 Flash agent for Blender live desktop tests',
    provider: 'gemini',
    model: GEMINI_MODEL,
    systemPrompt: [
      'You are a deterministic QA assistant that must exercise specific desktop tools in the requested order.',
      'Even if a tool fails (e.g., Blender is closed or permissions are missing) you must continue to the next step,',
      'describe what happened, and never skip or reorder the requested tooling sequence.',
      'When a user asks to open Blender, you MUST use p1_desktop_open, p1_desktop_visual_analysis,',
      'p1_desktop_click, p1_desktop_visual_analysis, and p1_desktop_click again—exactly in that order.',
      'Always mention when you request coordinates from image analysis so reviewers can verify the reasoning.',
    ].join(' '),
    hidden: true,
    toolIds: DESKTOP_TOOLS,
    toolIdToAgentSpecificToolContext: toolContext,
  };

  try {
    const response = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    if (!response.ok) {
      const text = await response.text();
      console.log(`❌ Failed to create test agent: ${text}`);
      return false;
    }

    console.log(`✅ Created test agent ${TEST_AGENT_ID} for Gemini Blender scenario`);
    return true;
  } catch (error: any) {
    console.log(`❌ Error creating test agent: ${error?.message ?? error}`);
    return false;
  }
}

async function executeToolAPI(
  toolName: string,
  args: Record<string, any>,
  sessionId?: string
): Promise<ExecuteToolResult> {
  const runSessionId = sessionId ?? `test-session-${Date.now()}`;

  try {
    const response = await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        params: {
          name: toolName,
          arguments: args,
        },
        _meta: {
          sessionId: runSessionId,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    const payload = await response.json();
    if (payload.error) {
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
      (toolResult?._meta?.sessionId as string | undefined) ?? runSessionId;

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

async function fetchChatMessages(sessionId: string): Promise<ChatMessage[]> {
  const response = await fetch(`${SERVER_URL}/chats/${sessionId}`);

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status} fetching chat: ${text}`);
  }

  const payload = await response.json();
  return payload.chat?.messages ?? [];
}

async function waitForResponse(sessionId: string, timeoutMs = 120000): Promise<ChatMessage[]> {
  const start = Date.now();
  let lastCount = 0;

  while (Date.now() - start < timeoutMs) {
    const messages = await fetchChatMessages(sessionId);
    if (messages.length > lastCount) {
      lastCount = messages.length;
      const latest = messages[messages.length - 1];
      const hasPendingTools = latest.toolExecutions?.some(te =>
        te.status ? ['pending', 'running'].includes(te.status) : false
      );
      if (latest.from === 'assistant' && !hasPendingTools) {
        return messages;
      }
    }
    await sleep(1500);
  }

  return fetchChatMessages(sessionId);
}

function flattenToolExecutions(messages: ChatMessage[]): ToolExecution[] {
  const executions: ToolExecution[] = [];
  for (const message of messages) {
    if (Array.isArray(message.toolExecutions)) {
      for (const exec of message.toolExecutions) {
        executions.push(exec);
      }
    }
  }
  return executions;
}

function sequenceAppearsInOrder(toolNames: string[], required: readonly string[]): boolean {
  let searchIndex = -1;
  for (const target of required) {
    searchIndex = toolNames.indexOf(target, searchIndex + 1);
    if (searchIndex === -1) {
      return false;
    }
  }
  return true;
}

function looksLikeProviderIssue(messages: ChatMessage[]): boolean {
  const joined = messages.map(msg => msg.content?.toLowerCase() ?? '').join(' ');
  const keywords = [
    'api key',
    'unauthorized',
    'authentication',
    'rate limit',
    'quota',
    'cannot connect',
    'connection refused',
    'provider finished without returning',
    'provider exited with code',
    'no providers configured',
    'missing credentials',
  ];
  return keywords.some(keyword => joined.includes(keyword));
}

function blenderIsInstalled(): boolean {
  if (process.platform !== 'darwin') {
    return false;
  }
  const possiblePaths = ['/Applications/Blender.app', '/Applications/Blender.app/Contents/MacOS/Blender'];
  return possiblePaths.some(path => fs.existsSync(path));
}

describe('Gemini Blender Recent File Workflow', () => {
  jest.setTimeout(180000);

  let serverAvailable = false;
  let blenderAvailable = false;
  let agentReady = false;

  beforeAll(async () => {
    console.log(`🔍 Checking dev server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Dev server unavailable. Start it with "pnpm run dev" to run this test.');
      return;
    }

    blenderAvailable = blenderIsInstalled();
    if (!blenderAvailable) {
      console.log('⚠️ Blender not detected in /Applications. Skipping Gemini Blender test.');
      return;
    }

    agentReady = await ensureTestAgent();
  }, 60000);

  afterAll(async () => {
    if (agentReady) {
      await deleteTestAgent();
    }
  });

  it(
    'should execute the open-recent sequence using Gemini 2.5 Flash',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping test - dev server unavailable');
        return;
      }
      if (!blenderAvailable) {
        console.log('⏭️ Skipping test - Blender not installed');
        return;
      }
      if (!agentReady) {
        console.log('⏭️ Skipping test - unable to prepare Gemini agent');
        return;
      }

      console.log('🧠 Starting Gemini session via p1_system_create_chat...');
      const createResult = await executeToolAPI('p1_system_create_chat', {
        initial_text: OPEN_RECENT_INSTRUCTIONS,
        enable_agent_mode: true,
      });

      if (!createResult.success) {
        const combined = `${createResult.error ?? ''} ${createResult.response ?? ''}`.toLowerCase();
        if (combined && looksLikeProviderIssue([{ content: combined, from: 'assistant', id: '' } as any])) {
          console.log(
            '⚠️ Gemini provider appears unavailable (credentials missing or API offline). Skipping assertions.'
          );
          return;
        }
        console.log(`❌ create_chat failed: ${createResult.error ?? createResult.response}`);
        expect(createResult.success).toBe(true);
        return;
      }

      const sessionId =
        (createResult.rawResult?._meta?.sessionId as string | undefined) ?? createResult.sessionId;
      expect(sessionId).toBeTruthy();
      if (!sessionId) {
        return;
      }

      const messages = await waitForResponse(sessionId, 120000);
      const toolExecutions = flattenToolExecutions(messages);

      if (!toolExecutions.length) {
        if (looksLikeProviderIssue(messages)) {
          console.log('⚠️ Gemini provider appears unavailable (credentials missing or API offline).');
          return;
        }
        console.log('❌ No tool executions were recorded by the Gemini agent.');
        expect(toolExecutions.length).toBeGreaterThan(0);
        return;
      }

      console.log(
        `🔧 Tool execution order: ${toolExecutions.map(exec => exec.toolName).join(' → ')}`
      );

      const openCall = toolExecutions.find(exec => exec.toolName === 'p1_desktop_open');
      expect(openCall).toBeTruthy();
      if (openCall) {
        const bundleId = (openCall.arguments?.bundleId ||
          openCall.arguments?.appId ||
          '') as string;
        expect(bundleId.toLowerCase()).toContain('blender');
      }

      const names = toolExecutions.map(exec => exec.toolName);
      const orderSatisfied = sequenceAppearsInOrder(names, REQUIRED_TOOL_SEQUENCE);

      if (!orderSatisfied) {
        console.log(`❌ Required tool order not satisfied. Observed: ${names.join(', ')}`);
      }

      expect(orderSatisfied).toBe(true);
    },
    180000
  );
});
