/**
 * Integration test that exercises Gemini 2.5 Flash on a Blender desktop workflow.
 *
 * The test spins up a Gemini-only agent and asks it to open Blender's most
 * recent file using a specific desktop-tool sequence:
 *   1. p1_desktop (action=open, launch Blender)
 *   2. p1_desktop (action=view, locate File ▸ Open Recent)
 *   3. p1_desktop (action=click, activate Open Recent)
 *   4. p1_desktop (action=view, inspect the recents menu)
 *   5. p1_desktop (action=click, pick any recent file entry)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS host with Blender installed in /Applications
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tests/gemini-blender-open-recent.test.ts --runInBand
 */

import * as fs from 'fs';
import * as path from 'path';
import { TestHarness } from '@aglit-ai/testing';

const GEMINI_MODEL = 'gemini-2.5-flash';
const TEST_AGENT_ID = 'test-gemini-blender';
const IS_DARWIN = process.platform === 'darwin';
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
if (!IS_DARWIN) {
  console.log('⏭️ Skipping Gemini Blender test because macOS is required');
}

const REQUIRED_TOOL_SEQUENCE = [
  'p1_desktop',
  'p1_desktop',
  'p1_desktop',
  'p1_desktop',
  'p1_desktop',
  'p1_system',
] as const;

const OPEN_RECENT_INSTRUCTIONS = [
  'Open the most recent Blender file using ONLY desktop tools. Follow this exact order and rely on the vision metadata bundled with each p1_desktop view response—do NOT call p1_file with action image_analyze.',
  '1. Call p1_desktop (action=open, bundle org.blenderfoundation.blender, appName Blender) and wait for launch.',
  '2. Use p1_desktop (action=view) to capture the File menu. Read the first entry in `result.windows`, inspect `vision.indexPath` / `vision.indexUri` (the JSON index) via a terminal tool to find File ▸ Open Recent. Compute window-relative coordinates and convert them to screen coordinates using the provided bounds.',
  '3. Use p1_desktop (action=click) with those coordinates and the exact `windowId` from the p1_desktop view response.',
  '4. Run p1_desktop (action=view) again to capture the recents menu and pick the top entry using the JSON pointed to by `vision.indexPath`. Never call p1_file with action image_analyze.',
  '5. Use p1_desktop (action=click) on that recent file entry (again referencing the correct windowId).',
  '6. Finish by calling p1_system with action respond_to_user summarizing which recent file was opened and whether the workflow succeeded.',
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

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function normalizeChatMessages(messages: Array<{ role: string; content: string }>): ChatMessage[] {
  return messages.map((msg, index) => ({
    id: `${index}`,
    from: msg.role,
    content: msg.content,
  }));
}

function normalizeToolExecutions(raw: any[] | undefined): ToolExecution[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((entry, index) => ({
    id: entry?.id || `${entry?.toolName || 'tool'}-${index}`,
    toolName: entry?.toolName,
    status: entry?.isError ? 'error' : 'completed',
    arguments: entry?.arguments,
    result: entry?.result,
  }));
}

async function waitForResponse(
  harness: TestHarness,
  sessionId: string,
  agentId: string,
  timeoutMs = 120000
): Promise<{ messages: ChatMessage[]; toolExecutions: ToolExecution[] }> {
  const start = Date.now();
  let lastCount = 0;
  let latestMessages: ChatMessage[] = [];
  let latestToolExecutions: ToolExecution[] = [];

  while (Date.now() - start < timeoutMs) {
    const chat = await harness.getChat(sessionId, { agentId });
    latestMessages = normalizeChatMessages(chat.conversation.messages);
    latestToolExecutions = normalizeToolExecutions(chat.conversation.toolExecutions);

    if (latestMessages.length > lastCount) {
      lastCount = latestMessages.length;
      const latest = latestMessages[latestMessages.length - 1];
      if (latest.from === 'assistant') {
        return { messages: latestMessages, toolExecutions: latestToolExecutions };
      }
    }
    await sleep(1500);
  }

  const chat = await harness.getChat(sessionId, { agentId });
  latestMessages = normalizeChatMessages(chat.conversation.messages);
  latestToolExecutions = normalizeToolExecutions(chat.conversation.toolExecutions);

  return { messages: latestMessages, toolExecutions: latestToolExecutions };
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
  const possiblePaths = [
    '/Applications/Blender.app',
    '/Applications/Blender.app/Contents/MacOS/Blender',
  ];
  return possiblePaths.some(path => fs.existsSync(path));
}

describe('Gemini Blender Recent File Workflow', () => {
  jest.setTimeout(180000);

  let harness: TestHarness;
  let testAgentId = TEST_AGENT_ID;
  let blenderAvailable = false;

  beforeAll(async () => {
    if (shouldSkipForProviderFilter) {
      throw new Error(`Gemini provider excluded by filter (${providerFilterEnv ?? 'unknown'})`);
    }
    if (!IS_DARWIN) {
      throw new Error('Gemini Blender test requires macOS.');
    }
    harness = new TestHarness();
    await harness.ensureServerAvailable({ throwOnFailure: true });

    blenderAvailable = blenderIsInstalled();
    if (!blenderAvailable) {
      throw new Error('Blender not detected in /Applications.');
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'Gemini Blender Test Agent',
      shortDescription: 'Gemini 2.5 Flash agent for Blender live desktop tests',
      provider: 'gemini',
      model: GEMINI_MODEL,
      systemPrompt: [
        'You are a deterministic QA assistant that must exercise specific desktop tools in the requested order.',
        'Even if a tool fails (e.g., Blender is closed or permissions are missing) you must continue to the next step,',
        'describe what happened, and never skip or reorder the requested tooling sequence.',
        'When a user asks to open Blender, you MUST use p1_desktop (action=open), p1_desktop (action=view),',
        'p1_desktop (action=click), p1_desktop (action=view), p1_desktop (action=click), and finally p1_system (action=respond_to_user) -- exactly in that order.',
        'Each p1_desktop view response includes `windows` with a pointer to the JSON index file. Use that JSON data (read it with terminal tools) to find menu entries, compute coordinates yourself, and always include the corresponding `windowId` in every p1_desktop click call. Do not call p1_file with action image_analyze.',
      ].join(' '),
      hidden: true,
      toolIds: ['p1_chat', 'p1_desktop', 'p1_system'],
    });
    testAgentId = agent.id;
  }, 60000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('should execute the open-recent sequence using Gemini 2.5 Flash', async () => {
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

    console.log('🧠 Starting Gemini session via p1_chat send_message...');
    const createResult = await harness.executeTool('p1_chat', {
      action: 'send_message',
      agent_id: testAgentId,
      message: OPEN_RECENT_INSTRUCTIONS,
      await_response: true,
      enable_agent_mode: true,
    });

    if (!createResult.success) {
      const combined = `${createResult.error ?? ''} ${createResult.response ?? ''}`.toLowerCase();
      if (
        combined &&
        looksLikeProviderIssue([{ content: combined, from: 'assistant', id: '' } as any])
      ) {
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

    const { messages, toolExecutions } = await waitForResponse(
      harness,
      sessionId,
      testAgentId,
      120000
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

    const openCall = toolExecutions.find(exec => exec.toolName === 'p1_desktop');
    expect(openCall).toBeTruthy();
    if (openCall) {
      const bundleId = (openCall.arguments?.bundleId || openCall.arguments?.appId || '') as string;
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

    const viewLog = loadToolResultFromConversation(conversationPath, 'p1_desktop');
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
  }, 180000);
});

function loadToolResultFromConversation(
  conversationPath: string,
  toolName: string
): {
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
