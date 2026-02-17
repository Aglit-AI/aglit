/**
 * Real send_message E2E for seeded Google Sheets skill.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-google-sheets-send-message.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import { spawnSync } from 'child_process';

type GlobalSkillRecord = {
  id: string;
  name: string;
  actions: Array<{ name: string }>;
};

type SkillsListResponse = {
  success: boolean;
  skills: GlobalSkillRecord[];
};

type SystemSettings = {
  chatProvider?: string;
  chatModel?: string;
};

type GetChatResponse = {
  success: boolean;
  operation: 'get';
  conversation: {
    id: string;
    agentId: string;
    title: string;
    messages: Array<{ role: string; content: string }>;
  };
};

const harness = new TestHarness();
const TEST_QUERY = 'open google sheets and format this sheet with gemini';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const requestJson = async <T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${path}: ${text}`);
  }
  return (await response.json()) as T;
};

const SUPPORTED_TEST_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);
const normalizeProviderForTest = (value?: string): 'codex' | 'claude' | 'gemini' | 'qwen' => {
  const normalized = (value || '').trim().toLowerCase();
  if (SUPPORTED_TEST_PROVIDERS.has(normalized)) {
    return normalized as 'codex' | 'claude' | 'gemini' | 'qwen';
  }
  return 'codex';
};

async function main(): Promise<void> {
  let createdAgentId: string | null = null;
  const keepAgent = process.env.AGLIT_E2E_KEEP_AGENT === '1';
  try {
    const available = await harness.ensureServerAvailable({ throwOnFailure: true });
    if (!available) {
      throw new Error('Desktop API server is unavailable');
    }

    const skillsResponse = await requestJson<SkillsListResponse>(harness.baseUrl, '/skills');
    const googleSheetsSkill = (skillsResponse.skills || []).find(
      skill =>
        skill.id === 'seed_custom_web_google_sheets' ||
        skill.name.toLowerCase().includes('google sheets')
    );

    if (!googleSheetsSkill) {
      throw new Error('Seeded Google Sheets skill not found in /skills');
    }

    const settings = await requestJson<SystemSettings>(harness.baseUrl, '/system/settings', {
      method: 'GET',
    }).catch(() => ({}));
    const envProviderRaw = process.env.AGLIT_E2E_PROVIDER;
    const provider = envProviderRaw
      ? normalizeProviderForTest(envProviderRaw)
      : normalizeProviderForTest(settings.chatProvider);
    const model =
      typeof settings.chatModel === 'string' && settings.chatModel.trim()
        ? settings.chatModel.trim()
        : undefined;

    const agent = await harness.createTestAgent({
      name: 'Skills Google Sheets Send Message E2E Agent',
      provider,
      model,
      toolIds: ['p1_chat', 'p1_browser'],
      hidden: !keepAgent,
      systemPrompt: `You are an assistant running a Google Sheets skill verification.
For this test query, your first tool call MUST be p1_browser action="navigate" with url "https://docs.google.com/spreadsheets/".
After navigation, answer with one line that starts with GOOGLE_SHEETS_ACTION: and mention one concrete action name such as ask_gemini or format_sheet.
Include a short note confirming Sheets was opened.`,
    });
    createdAgentId = agent.id;

    await requestJson<{ success: boolean }>(
      harness.baseUrl,
      `/skills/agent/${encodeURIComponent(agent.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ skillIds: [googleSheetsSkill.id] }),
      }
    );

    const sendResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: TEST_QUERY,
        await_response: true,
      } as any,
      'root-agent',
      {
        sessionId: null,
        timeout: 180000,
        reason: 'E2E send_message test for seeded Google Sheets skill',
      }
    );

    if (!sendResult.success) {
      throw new Error(sendResult.error || sendResult.response || 'send_message failed');
    }

    const sessionId =
      (sendResult.rawResult?._meta?.sessionId as string | undefined) || sendResult.sessionId;
    if (!sessionId) {
      throw new Error('No sessionId returned from send_message');
    }

    let assistantText = '';
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const chat = (await harness.getChat(sessionId, { agentId: agent.id })) as GetChatResponse;
      const transcriptAssistant = (chat.conversation.messages || [])
        .filter(msg => msg.role === 'assistant')
        .map(msg => (typeof msg.content === 'string' ? msg.content : ''))
        .join('\n');
      const combined = [sendResult.response || '', transcriptAssistant]
        .filter(Boolean)
        .join('\n')
        .trim();
      if (combined) {
        assistantText = combined.toLowerCase();
        break;
      }
      await sleep(1500);
    }

    const containsSheets =
      assistantText.includes('google sheets') ||
      assistantText.includes('seed_custom_web_google_sheets');
    const containsAction =
      assistantText.includes('format_sheet') ||
      assistantText.includes('ask_gemini') ||
      assistantText.includes('modify_sheet');

    if (!containsSheets) {
      throw new Error(
        `Assistant output did not reference Google Sheets skill context. Output: ${assistantText
          .slice(0, 1200)
          .replace(/\s+/g, ' ')}`
      );
    }
    if (!containsAction) {
      throw new Error(
        `Assistant output did not reference a concrete Google Sheets action. Output: ${assistantText
          .slice(0, 1200)
          .replace(/\s+/g, ' ')}`
      );
    }

    console.log(
      JSON.stringify(
        {
          success: true,
          provider,
          sessionId,
          skillId: googleSheetsSkill.id,
          query: TEST_QUERY,
        },
        null,
        2
      )
    );

    if (keepAgent && sessionId !== 'hidden') {
      spawnSync(
        'node',
        [
          'packages/desktop-app/scripts/open-chat-session.js',
          '--agentId',
          agent.id,
          '--sessionId',
          sessionId,
          '--mode',
          'voice',
        ],
        { stdio: 'inherit' }
      );
    }
  } finally {
    if (createdAgentId && !keepAgent) {
      await harness.cleanup();
    }
  }
}

main().catch(async error => {
  console.error(
    JSON.stringify(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  if (process.env.AGLIT_E2E_KEEP_AGENT !== '1') {
    await harness.cleanup();
  }
  process.exit(1);
});
