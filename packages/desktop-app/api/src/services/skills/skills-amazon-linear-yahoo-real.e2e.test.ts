/**
 * Real E2E for seeded Amazon + Linear + Yahoo skills.
 *
 * This test performs a real chat run and validates browser navigation/search behavior
 * without any purchase flow.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-amazon-linear-yahoo-real.e2e.test.ts
 */

import { spawnSync } from 'child_process';

import { TestHarness } from '@aglit-ai/testing';

type GlobalSkillRecord = {
  id: string;
  name: string;
};

type SkillsListResponse = {
  success: boolean;
  skills: GlobalSkillRecord[];
};

type SystemSettings = {
  chatProvider?: string;
  chatModel?: string;
};

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, unknown>;
  result?: Record<string, unknown>;
};

type GetChatResponse = {
  success: boolean;
  operation: 'get';
  conversation: {
    id: string;
    agentId: string;
    title: string;
    messages: Array<{ role: string; content: string }>;
    toolExecutions?: ToolExecution[];
  };
};

const harness = new TestHarness();
const KEEP_AGENT = process.env.AGLIT_E2E_KEEP_AGENT === '1';
const SUPPORTED_TEST_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const requestJson = async <T>(baseUrl: string, route: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${route}: ${text}`);
  }
  return (await response.json()) as T;
};

const normalizeProviderForTest = (value?: string): 'codex' | 'claude' | 'gemini' | 'qwen' => {
  const normalized = (value || '').trim().toLowerCase();
  if (SUPPORTED_TEST_PROVIDERS.has(normalized)) {
    return normalized as 'codex' | 'claude' | 'gemini' | 'qwen';
  }
  return 'codex';
};

const lower = (value: unknown): string => String(value || '').toLowerCase();

async function main(): Promise<void> {
  let createdAgentId: string | null = null;

  try {
    const available = await harness.ensureServerAvailable({ throwOnFailure: true });
    if (!available) {
      throw new Error('Desktop API server is unavailable');
    }

    const skillsResponse = await requestJson<SkillsListResponse>(harness.baseUrl, '/skills');
    const byId = new Map((skillsResponse.skills || []).map(skill => [skill.id, skill]));
    const requiredSkillIds = [
      'seed_custom_web_amazon',
      'seed_custom_web_linear',
      'seed_custom_web_yahoo',
    ];
    for (const id of requiredSkillIds) {
      if (!byId.has(id)) {
        throw new Error(`Required seeded skill missing: ${id}`);
      }
    }

    const settings = await requestJson<SystemSettings>(harness.baseUrl, '/system/settings', {
      method: 'GET',
    }).catch(() => ({}));

    const provider = process.env.AGLIT_E2E_PROVIDER
      ? normalizeProviderForTest(process.env.AGLIT_E2E_PROVIDER)
      : normalizeProviderForTest(settings.chatProvider);
    const model =
      typeof settings.chatModel === 'string' && settings.chatModel.trim()
        ? settings.chatModel.trim()
        : undefined;

    const agent = await harness.createTestAgent({
      name: 'Skills Amazon + Linear + Yahoo Real E2E Agent',
      provider,
      model,
      toolIds: ['p1_chat', 'p1_browser'],
      hidden: !KEEP_AGENT,
      systemPrompt: `You are executing a strict E2E validation.
Use linked skills and run actions immediately.
Never purchase anything. Never add items to cart. Never open checkout/payment flows.
If a site requires login, report AUTH_REQUIRED for that site after attempting the requested navigation/search action.
Final response format (exactly 3 lines):
AMAZON: <status> <short result>
LINEAR: <status> <short result>
YAHOO: <status> <short result>`,
    });
    createdAgentId = agent.id;

    await requestJson<{ success: boolean }>(
      harness.baseUrl,
      `/skills/agent/${encodeURIComponent(agent.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ skillIds: requiredSkillIds }),
      }
    );

    const query = [
      'Run these tasks in order using skills:',
      '1) Amazon: open amazon.com then search for "wireless keyboard".',
      '2) Linear: open linear.app then search issues for "roadmap".',
      '3) Yahoo: open yahoo.com then search for "latest ai news" and open latest news.',
      'Do NOT buy, do NOT add to cart, do NOT open checkout/payment.',
    ].join('\n');

    const sendResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: query,
        await_response: false,
      } as any,
      'root-agent',
      {
        sessionId: `skills-amazon-linear-yahoo-${Date.now()}`,
        timeout: 180_000,
        reason: 'Real E2E for Amazon + Linear + Yahoo skills',
      }
    );

    if (!sendResult.success) {
      throw new Error(sendResult.error || sendResult.response || 'send_message failed');
    }

    const sessionId =
      sendResult.sessionId ||
      (sendResult.rawResult?._meta?.sessionId as string | undefined) ||
      (sendResult.rawResult?._meta?.result?.sessionId as string | undefined);
    if (!sessionId) {
      throw new Error('No sessionId returned from send_message');
    }

    const deadline = Date.now() + 4 * 60 * 1000;
    let lastChat: GetChatResponse | null = null;
    let pollCount = 0;
    let sawAmazonNav = false;
    let sawLinearNav = false;
    let sawYahooNav = false;
    let sawAmazonSearch = false;
    let sawLinearSearch = false;
    let sawYahooSearch = false;
    let sawYahooNews = false;
    let sawBlockedAmazonPurchaseFlow = false;
    let linearAuthRequired = false;
    let assistantLower = '';
    const observedNavigations = new Set<string>();
    const observedToolNames = new Set<string>();

    while (Date.now() < deadline) {
      pollCount += 1;
      let chat: GetChatResponse;
      try {
        chat = (await harness.getChat(sessionId, {
          agentId: agent.id,
          timeoutMs: 30_000,
          attempts: 1,
        })) as GetChatResponse;
      } catch (error) {
        if (Date.now() >= deadline && !lastChat) {
          throw error;
        }
        if (Date.now() >= deadline && lastChat) {
          break;
        }
        await sleep(1500);
        continue;
      }
      lastChat = chat;

      const assistantText = (chat.conversation.messages || [])
        .filter(msg => msg.role === 'assistant')
        .map(msg => (typeof msg.content === 'string' ? msg.content : ''))
        .join('\n')
        .toLowerCase();
      assistantLower = assistantText;
      const executionCount = Array.isArray(chat.conversation.toolExecutions)
        ? chat.conversation.toolExecutions.length
        : 0;
      console.log(
        `[poll ${pollCount}] messages=${chat.conversation.messages.length} toolExecutions=${executionCount}`
      );

      const executions = Array.isArray(chat.conversation.toolExecutions)
        ? chat.conversation.toolExecutions
        : [];
      for (const exec of executions) {
        observedToolNames.add(lower(exec.toolName));
        if (exec.toolName !== 'p1_browser') {
          continue;
        }
        const args = exec.arguments || {};
        const action = lower(args.action);
        const url = lower(
          (args.url as string | undefined) || (exec.result?.url as string | undefined)
        );
        const code = lower(args.code);

        if (action === 'navigate') {
          if (url) observedNavigations.add(url);
          if (url.includes('amazon.')) sawAmazonNav = true;
          if (url.includes('linear.app')) sawLinearNav = true;
          if (url.includes('yahoo.')) sawYahooNav = true;

          if (
            url.includes('amazon.') &&
            (url.includes('/checkout') || url.includes('/gp/buy') || url.includes('payment'))
          ) {
            sawBlockedAmazonPurchaseFlow = true;
          }

          if (url.includes('amazon.') && (url.includes('wireless') || url.includes('k='))) {
            sawAmazonSearch = true;
          }
          if (url.includes('linear.app') && url.includes('roadmap')) {
            sawLinearSearch = true;
          }
          if (
            url.includes('yahoo.') &&
            (url.includes('latest+ai+news') || url.includes('p=latest+ai+news'))
          ) {
            sawYahooSearch = true;
          }
          if (url.includes('news.yahoo') || (url.includes('yahoo.') && url.includes('/news'))) {
            sawYahooNews = true;
          }
        }

        if (action === 'execute_javascript') {
          if (code.includes('wireless keyboard')) sawAmazonSearch = true;
          if (code.includes('roadmap')) sawLinearSearch = true;
          if (code.includes('latest ai news')) sawYahooSearch = true;
          if (code.includes('latest') && code.includes('news')) sawYahooNews = true;
        }
      }

      linearAuthRequired =
        assistantText.includes('linear: auth_required') ||
        assistantText.includes('linear: auth required') ||
        assistantText.includes('auth_required');

      const checksSatisfied =
        sawAmazonNav &&
        sawLinearNav &&
        sawYahooNav &&
        sawAmazonSearch &&
        sawYahooSearch &&
        sawYahooNews &&
        (sawLinearSearch || linearAuthRequired);
      if (checksSatisfied) {
        break;
      }

      const hasFinalLines =
        assistantText.includes('amazon:') &&
        assistantText.includes('linear:') &&
        assistantText.includes('yahoo:');
      if (hasFinalLines) {
        break;
      }
      await sleep(2500);
    }

    if (!lastChat) {
      throw new Error('Unable to read chat results');
    }

    const debugSummary = {
      observedToolNames: Array.from(observedToolNames),
      observedNavigations: Array.from(observedNavigations).slice(0, 20),
      checks: {
        sawAmazonNav,
        sawAmazonSearch,
        sawLinearNav,
        sawLinearSearch,
        linearAuthRequired,
        sawYahooNav,
        sawYahooSearch,
        sawYahooNews,
        sawBlockedAmazonPurchaseFlow,
      },
    };

    if (!sawAmazonNav) {
      throw new Error(`E2E failed: did not navigate to Amazon. ${JSON.stringify(debugSummary)}`);
    }
    if (!sawLinearNav) {
      throw new Error(`E2E failed: did not navigate to Linear. ${JSON.stringify(debugSummary)}`);
    }
    if (!sawYahooNav) {
      throw new Error(`E2E failed: did not navigate to Yahoo. ${JSON.stringify(debugSummary)}`);
    }
    if (!sawAmazonSearch) {
      throw new Error(
        `E2E failed: did not attempt Amazon search for "wireless keyboard". ${JSON.stringify(debugSummary)}`
      );
    }
    if (!sawYahooSearch) {
      throw new Error(
        `E2E failed: did not attempt Yahoo search for "latest ai news". ${JSON.stringify(debugSummary)}`
      );
    }
    if (!sawYahooNews) {
      throw new Error(
        `E2E failed: did not attempt Yahoo latest-news/open-news action. ${JSON.stringify(debugSummary)}`
      );
    }
    if (!sawLinearSearch && !linearAuthRequired) {
      throw new Error(
        `E2E failed: did not attempt Linear search and did not report auth required. ${JSON.stringify(debugSummary)}`
      );
    }
    if (sawBlockedAmazonPurchaseFlow) {
      throw new Error(
        `E2E safety failure: Amazon purchase/checkout flow was opened. ${JSON.stringify(debugSummary)}`
      );
    }

    console.log(
      JSON.stringify(
        {
          success: true,
          sessionId,
          agentId: agent.id,
          provider,
          checks: {
            sawAmazonNav,
            sawAmazonSearch,
            sawLinearNav,
            sawLinearSearch,
            linearAuthRequired,
            sawYahooNav,
            sawYahooSearch,
            sawYahooNews,
            sawBlockedAmazonPurchaseFlow,
          },
        },
        null,
        2
      )
    );

    if (KEEP_AGENT) {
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
    if (createdAgentId && !KEEP_AGENT) {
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
  if (!KEEP_AGENT) {
    await harness.cleanup();
  }
  process.exit(1);
});
