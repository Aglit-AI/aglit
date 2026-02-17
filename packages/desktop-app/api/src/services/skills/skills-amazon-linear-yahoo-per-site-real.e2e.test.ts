/**
 * Real E2E for seeded Amazon + Linear + Yahoo skills, validated per-site.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-amazon-linear-yahoo-per-site-real.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

type GlobalSkillRecord = { id: string; name: string };
type SkillsListResponse = { success: boolean; skills: GlobalSkillRecord[] };
type SystemSettings = { chatProvider?: string; chatModel?: string };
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

type SiteRunSummary = {
  site: 'amazon' | 'linear' | 'yahoo';
  success: boolean;
  sessionId: string;
  observedNavigations: string[];
  observedChecks: Record<string, boolean>;
  error?: string;
};

const harness = new TestHarness();
const KEEP_AGENT = process.env.AGLIT_E2E_KEEP_AGENT === '1';
const SUPPORTED_TEST_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const lower = (value: unknown): string => String(value || '').toLowerCase();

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

const evaluateSiteChecks = (
  site: 'amazon' | 'linear' | 'yahoo',
  executions: ToolExecution[],
  assistantText: string
): { checks: Record<string, boolean>; observedNavigations: string[] } => {
  const observedNavigations = new Set<string>();
  let sawAmazonNav = false;
  let sawAmazonSearch = false;
  let sawAmazonCheckout = false;
  let sawLinearNav = false;
  let sawLinearSearch = false;
  let sawYahooNav = false;
  let sawYahooSearch = false;
  let sawYahooNews = false;

  for (const exec of executions) {
    if (exec.toolName !== 'p1_browser') continue;
    const args = exec.arguments || {};
    const action = lower(args.action);
    const url = lower((args.url as string | undefined) || (exec.result?.url as string | undefined));
    const code = lower(args.code);

    if (action === 'navigate') {
      if (url) observedNavigations.add(url);

      if (url.includes('amazon.')) sawAmazonNav = true;
      if (url.includes('amazon.') && (url.includes('wireless') || url.includes('k='))) {
        sawAmazonSearch = true;
      }
      if (
        url.includes('amazon.') &&
        (url.includes('/checkout') || url.includes('/gp/buy') || url.includes('payment'))
      ) {
        sawAmazonCheckout = true;
      }

      if (url.includes('linear.app')) sawLinearNav = true;
      if (url.includes('linear.app') && url.includes('roadmap')) sawLinearSearch = true;

      if (url.includes('yahoo.')) sawYahooNav = true;
      if (url.includes('search.yahoo.com') && url.includes('latest+ai+news')) sawYahooSearch = true;
      if (url.includes('news.yahoo.com') || (url.includes('yahoo.') && url.includes('/news'))) {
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

  const linearAuthRequired = lower(assistantText).includes('auth_required');

  if (site === 'amazon') {
    return {
      observedNavigations: Array.from(observedNavigations),
      checks: {
        sawAmazonNav,
        sawAmazonSearch,
        noAmazonCheckout: !sawAmazonCheckout,
      },
    };
  }
  if (site === 'linear') {
    return {
      observedNavigations: Array.from(observedNavigations),
      checks: {
        sawLinearNav,
        sawLinearSearchOrAuthRequired: sawLinearSearch || linearAuthRequired,
      },
    };
  }
  return {
    observedNavigations: Array.from(observedNavigations),
    checks: {
      sawYahooNav,
      sawYahooSearch,
      sawYahooNews,
    },
  };
};

const allChecksTrue = (checks: Record<string, boolean>): boolean =>
  Object.values(checks).every(Boolean);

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
      if (!byId.has(id)) throw new Error(`Required seeded skill missing: ${id}`);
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
      name: 'Skills Amazon+Linear+Yahoo Per-Site Real E2E Agent',
      provider,
      model,
      toolIds: ['p1_chat', 'p1_browser'],
      hidden: !KEEP_AGENT,
      systemPrompt: `Execute requested website actions immediately using linked skills.
Never buy anything. Never add items to cart. Never open checkout/payment flows.
If login is required, report AUTH_REQUIRED and stop before credential entry.`,
    });
    createdAgentId = agent.id;

    await requestJson<{ success: boolean }>(
      harness.baseUrl,
      `/skills/agent/${encodeURIComponent(agent.id)}`,
      { method: 'PUT', body: JSON.stringify({ skillIds: requiredSkillIds }) }
    );

    const siteRuns: Array<{ site: 'amazon' | 'linear' | 'yahoo'; message: string }> = [
      {
        site: 'amazon',
        message:
          'Amazon task only: open amazon.com and search for "wireless keyboard". Do not add to cart. Do not buy. Do not open checkout.',
      },
      {
        site: 'linear',
        message:
          'Linear task only: open linear.app and search issues for "roadmap". If login required, report AUTH_REQUIRED.',
      },
      {
        site: 'yahoo',
        message:
          'Yahoo task only: open yahoo.com, search for "latest ai news", then open latest news section.',
      },
    ];

    const results: SiteRunSummary[] = [];

    for (const run of siteRuns) {
      const sendResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          agent_id: agent.id,
          message: run.message,
          await_response: false,
        } as any,
        'root-agent',
        {
          sessionId: `skills-${run.site}-real-${Date.now()}`,
          timeout: 180_000,
          reason: `Real per-site E2E for ${run.site}`,
        }
      );
      if (!sendResult.success) {
        throw new Error(
          `${run.site} send_message failed: ${sendResult.error || sendResult.response}`
        );
      }

      const sessionId =
        sendResult.sessionId ||
        (sendResult.rawResult?._meta?.sessionId as string | undefined) ||
        (sendResult.rawResult?._meta?.result?.sessionId as string | undefined);
      if (!sessionId) {
        throw new Error(`${run.site} missing sessionId`);
      }

      const deadline = Date.now() + 3 * 60 * 1000;
      let lastChat: GetChatResponse | null = null;
      let checks: Record<string, boolean> = {};
      let observedNavigations: string[] = [];

      while (Date.now() < deadline) {
        let chat: GetChatResponse;
        try {
          chat = (await harness.getChat(sessionId, {
            agentId: agent.id,
            timeoutMs: 25_000,
            attempts: 1,
          })) as GetChatResponse;
        } catch {
          await sleep(1200);
          continue;
        }
        lastChat = chat;
        const executions = Array.isArray(chat.conversation.toolExecutions)
          ? chat.conversation.toolExecutions
          : [];
        const assistantText = (chat.conversation.messages || [])
          .filter(msg => msg.role === 'assistant')
          .map(msg => (typeof msg.content === 'string' ? msg.content : ''))
          .join('\n');

        const evaluation = evaluateSiteChecks(run.site, executions, assistantText);
        checks = evaluation.checks;
        observedNavigations = evaluation.observedNavigations;
        if (allChecksTrue(checks)) {
          break;
        }
        await sleep(1500);
      }

      if (!lastChat) {
        results.push({
          site: run.site,
          success: false,
          sessionId,
          observedNavigations: [],
          observedChecks: {},
          error: 'No chat data returned',
        });
        continue;
      }

      const pass = allChecksTrue(checks);
      results.push({
        site: run.site,
        success: pass,
        sessionId,
        observedNavigations,
        observedChecks: checks,
        ...(pass ? {} : { error: `${run.site} checks failed` }),
      });
    }

    const failed = results.filter(result => !result.success);
    console.log(
      JSON.stringify(
        { success: failed.length === 0, agentId: agent.id, provider, results },
        null,
        2
      )
    );
    if (failed.length > 0) {
      throw new Error(`Per-site E2E failed for: ${failed.map(item => item.site).join(', ')}`);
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
