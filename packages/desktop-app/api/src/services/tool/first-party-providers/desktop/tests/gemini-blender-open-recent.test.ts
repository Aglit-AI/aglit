/**
 * Integration test that exercises Gemini 2.5 Flash on a Blender desktop workflow.
 *
 * The test spins up a Gemini-only agent and asks it to open Blender's most
 * recent file using a specific desktop-tool sequence:
 *   1. p1_desktop_app (action=open, launch Blender)
 *   2. p1_desktop_window (action=view, locate File ▸ Open Recent)
 *   3. p1_desktop_input (action=click, activate Open Recent)
 *   4. p1_desktop_window (action=view, inspect the recents menu)
 *   5. p1_desktop_input (action=click, pick any recent file entry)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS host with Blender installed in /Applications
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tests/gemini-blender-open-recent.test.ts --runInBand
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const GEMINI_MODEL = 'gemini-2.5-flash';
const TEST_AGENT_ID = 'test-gemini-blender';
const providerFilterEnv =
  process.env.DESKTOP_TEST_PROVIDERS ||
  process.env.GEMINI_DESKTOP_PROVIDERS ||
  process.env.TEST_PROVIDERS ||
  process.env.PROVIDERS;
const providerFilter = providerFilterEnv
  ?.split(',')
  .map(value => value.trim().toLowerCase())
  .filter(Boolean);
const shouldSkipForProviderFilter =
  providerFilter && providerFilter.length > 0 ? !providerFilter.includes('gemini') : false;
if (shouldSkipForProviderFilter) {
  console.log(
    `⏭️ Skipping Gemini Blender test because provider filter excludes gemini (filter=${providerFilterEnv})`
  );
}
const describeGemini = shouldSkipForProviderFilter ? describe.skip : describe;

const REQUIRED_TOOL_SEQUENCE = [
  'p1_desktop_app',
  'p1_desktop_window',
  'p1_desktop_input',
  'p1_desktop_window',
  'p1_desktop_input',
  'p1_system_finalize_message',
] as const;

const DESKTOP_TOOLS = [
  'p1_system_create_chat',
  'p1_desktop_app',
  'p1_desktop_input',
  'p1_desktop_window',
  'p1_desktop_window',
  'p1_system_finalize_message',
] as const;

const OPEN_RECENT_INSTRUCTIONS = [
  'Open the most recent Blender file using ONLY desktop tools. Follow this exact order and rely on the vision metadata bundled with each p1_desktop_window response—do NOT call p1_file_image_analyze.',
  '1. Call p1_desktop_app (action=open, bundle org.blenderfoundation.blender, appName Blender) and wait for launch.',
  '2. Use p1_desktop_window (action=view) to capture the File menu. Read the first entry in `result.windows`, inspect `vision.indexPath` / `vision.indexUri` (the JSON index) via a terminal tool to find File ▸ Open Recent. Compute window-relative coordinates and convert them to screen coordinates using the provided bounds.',
  '3. Use p1_desktop_input (action=click) with those coordinates and the exact `windowId` from the p1_desktop_window response.',
  '4. Run p1_desktop_window (action=view) again to capture the recents menu and pick the top entry using the JSON pointed to by `vision.indexPath`. Never call p1_file_image_analyze.',
  '5. Use p1_desktop_input (action=click) on that recent file entry (again referencing the correct windowId).',
  '6. Finish by calling p1_system_finalize_message summarizing which recent file was opened and whether the workflow succeeded.',
  'Narrate each action briefly, continue even if a tool fails, but never introduce extra provider/tool calls.',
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
      'When a user asks to open Blender, you MUST use p1_desktop_app (action=open), p1_desktop_window (action=view),',
      'p1_desktop_input (action=click), p1_desktop_window (action=view), p1_desktop_input (action=click), and finally p1_system_finalize_message—exactly in that order.',
      'Each p1_desktop_window response includes `windows` with a pointer to the JSON index file. Use that JSON data (read it with terminal tools) to find menu entries, compute coordinates yourself, and always include the corresponding `windowId` in every p1_desktop_input call. Do not call p1_file_image_analyze.',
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
  const url = new URL(`${SERVER_URL}/chats/${sessionId}`);
  url.searchParams.set('agentId', TEST_AGENT_ID);
  const response = await fetch(url.toString());

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status} fetching chat: ${text}`);
  }

  const payload = await response.json();
  return payload.chat?.messages ?? [];
}

function readToolExecutionsFromConversation(sessionId: string): ToolExecution[] {
  try {
    const convoPath = path.join(
      os.homedir(),
      '.aglit-ai',
      'agents',
      TEST_AGENT_ID,
      'sessions',
      sessionId,
      'conversation.jsonl'
    );
    if (!fs.existsSync(convoPath)) {
      return [];
    }
    const lines = fs.readFileSync(convoPath, 'utf-8').trim().split('\n').filter(Boolean);
    const executions: ToolExecution[] = [];
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry?.role === 'tool' && typeof entry?.tool_name === 'string') {
          executions.push({
            id: entry.tool_use_id || entry.id || `${entry.tool_name}-${executions.length}`,
            toolName: entry.tool_name,
            status: entry.is_error ? 'error' : 'completed',
            arguments: entry.arguments,
            result: entry.content,
          });
        }
      } catch {
        continue;
      }
    }
    return executions;
  } catch {
    return [];
  }
}

async function waitForResponse(
  sessionId: string,
  timeoutMs = 120000
): Promise<{ messages: ChatMessage[]; toolExecutions: ToolExecution[] }> {
  const start = Date.now();
  let lastCount = 0;
  let latestMessages: ChatMessage[] = [];

  while (Date.now() - start < timeoutMs) {
    latestMessages = await fetchChatMessages(sessionId);
    if (latestMessages.length > lastCount) {
      lastCount = latestMessages.length;
      const latest = latestMessages[latestMessages.length - 1];
      const hasPendingTools = latest.toolExecutions?.some(te =>
        te.status ? ['pending', 'running'].includes(te.status) : false
      );
      if (latest.from === 'assistant' && !hasPendingTools) {
        const toolExecutions = flattenToolExecutions(latestMessages);
        return { messages: latestMessages, toolExecutions };
      }
    }
    await sleep(1500);
  }

  latestMessages = await fetchChatMessages(sessionId);
  let toolExecutions = flattenToolExecutions(latestMessages);

  if (!toolExecutions.length) {
    const logDeadline = Date.now() + 60000;
    while (Date.now() < logDeadline) {
      toolExecutions = readToolExecutionsFromConversation(sessionId);
      if (toolExecutions.length) {
        break;
      }
      await sleep(1500);
    }
  }

  return { messages: latestMessages, toolExecutions };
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

describeGemini('Gemini Blender Recent File Workflow', () => {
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
        __userInitiated: true,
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

      const { messages, toolExecutions } = await waitForResponse(sessionId, 120000);
      const conversationPath = path.join(
        os.homedir(),
        '.aglit-ai',
        'agents',
        TEST_AGENT_ID,
        'sessions',
        sessionId,
        'conversation.jsonl'
      );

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

      const openCall = toolExecutions.find(exec => exec.toolName === 'p1_desktop_app');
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
        console.log(`ℹ️ Detailed tool executions for session ${sessionId}:`);
        toolExecutions.forEach((exec, index) => {
          const status = exec.status ?? 'unknown';
          const argPreview = exec.arguments ? JSON.stringify(exec.arguments).slice(0, 200) : '';
          const resultPreview =
            typeof exec.result === 'string'
              ? exec.result.slice(0, 200)
              : exec.result
                ? JSON.stringify(exec.result).slice(0, 200)
                : '';
          console.log(
            `   ${index + 1}. ${exec.toolName} [status=${status}] args=${argPreview}${
              resultPreview ? ` result=${resultPreview}` : ''
            }`
          );
        });
        console.log(`ℹ️ Full conversation log: ${conversationPath}`);
      }

      expect(orderSatisfied).toBe(true);

      const viewLog = loadToolResultFromConversation(conversationPath, 'p1_desktop_window');
      expect(viewLog).toBeTruthy();
      expect(viewLog?.json).toBeTruthy();
      const firstWindow = viewLog?.json?.windows?.[0];
      expect(firstWindow).toBeTruthy();
      const visionMeta = firstWindow?.vision;
      expect(visionMeta).toBeTruthy();
      const indexPath = visionMeta?.indexPath as string | undefined;
      expect(typeof indexPath).toBe('string');
      if (indexPath) {
        const exists = fs.existsSync(indexPath);
        expect(exists).toBe(true);
        if (exists) {
          const rawIndex = fs.readFileSync(indexPath, 'utf-8');
          let indexData: any;
          try {
            indexData = JSON.parse(rawIndex);
          } catch (error) {
            console.log(`❌ Failed to parse vision index at ${indexPath}:`, error);
            throw error;
          }
          expect(indexData).toBeTruthy();
          expect(Array.isArray(indexData.elements)).toBe(true);
          expect(indexData.elements.length).toBeGreaterThan(0);
          expect(indexData.analysisSummary?.status).toBe('complete');
          const firstElement = indexData.elements[0];
          expect(firstElement).toBeTruthy();
          expect(typeof firstElement?.bbox?.x).toBe('number');
          expect(typeof firstElement?.bbox?.y).toBe('number');
          expect(typeof firstElement?.bbox?.width).toBe('number');
          expect(typeof firstElement?.bbox?.height).toBe('number');
        }
      }
    },
    180000
  );
});

function loadToolResultFromConversation(conversationPath: string, toolName: string): {
  text: string;
  json?: any;
} | null {
  if (!conversationPath || !fs.existsSync(conversationPath)) {
    return null;
  }

  const lines = fs
    .readFileSync(conversationPath, 'utf-8')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry?.role !== 'tool' || entry?.tool_name !== toolName) {
        continue;
      }
      const text = extractTextFromToolContent(entry.content);
      if (!text) {
        continue;
      }
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { text, json };
    } catch {
      continue;
    }
  }

  return null;
}

function extractTextFromToolContent(content: any): string | null {
  if (!content) {
    return null;
  }
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    for (const chunk of content) {
      if (chunk && typeof chunk.text === 'string') {
        return chunk.text;
      }
    }
  }
  if (typeof content === 'object' && typeof content.text === 'string') {
    return content.text;
  }
  return null;
}
