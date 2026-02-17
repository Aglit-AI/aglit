/**
 * Real send_message E2E for Gmail + Google Calendar seeded skills,
 * with an optional third "COS" skill case.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-gmail-calendar-cos-send-message.e2e.test.ts
 *
 * Optional:
 *   AGLIT_E2E_COS_SKILL_ID=seed_custom_web_<your_cos_skill> \
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-gmail-calendar-cos-send-message.e2e.test.ts
 */

import { spawnSync } from 'child_process';

import { TestHarness } from '@aglit-ai/testing';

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
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const SUPPORTED_TEST_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);
const normalizeProviderForTest = (value?: string): 'codex' | 'claude' | 'gemini' | 'qwen' => {
  const normalized = (value || '').trim().toLowerCase();
  if (SUPPORTED_TEST_PROVIDERS.has(normalized)) {
    return normalized as 'codex' | 'claude' | 'gemini' | 'qwen';
  }
  return 'codex';
};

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

const assertSkillHasActions = (
  skill: GlobalSkillRecord,
  expectedActionNames: string[],
  label: string
): void => {
  const actionSet = new Set((skill.actions || []).map(action => action.name));
  const missing = expectedActionNames.filter(name => !actionSet.has(name));
  if (missing.length > 0) {
    throw new Error(`${label} missing expected actions: ${missing.join(', ')}`);
  }
};

async function runSkillCase(options: {
  name: string;
  skillId: string;
  query: string;
  requiredTokensAny: string[];
  provider: 'codex' | 'claude' | 'gemini' | 'qwen';
  model?: string;
}): Promise<{ name: string; passed: boolean; details: string; sessionId?: string }> {
  const keepAgent = process.env.AGLIT_E2E_KEEP_AGENT === '1';
  let createdAgentId: string | null = null;

  try {
    const agent = await harness.createTestAgent({
      name: `Skills ${options.name} E2E Agent`,
      provider: options.provider,
      model: options.model,
      toolIds: ['p1_chat'],
      hidden: !keepAgent,
      systemPrompt: `You are validating one linked skill recipe.
Use this macro context: \${knowledge:recommendedSkills}
Respond in exactly 2 lines:
1) SKILL_ACTION: <one exact action key from the skill context>
2) TARGET: <website/app target from the skill context>
Do not call tools.`,
    });
    createdAgentId = agent.id;

    await requestJson<{ success: boolean }>(
      harness.baseUrl,
      `/skills/agent/${encodeURIComponent(agent.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ skillIds: [options.skillId] }),
      }
    );

    const sendResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: options.query,
        await_response: true,
      } as any,
      'root-agent',
      {
        sessionId: null,
        timeout: 180000,
        reason: `E2E send_message for ${options.name} skill`,
      }
    );

    if (!sendResult.success) {
      return {
        name: options.name,
        passed: false,
        details: sendResult.error || sendResult.response || 'send_message failed',
      };
    }

    const sessionId =
      (sendResult.rawResult?._meta?.sessionId as string | undefined) || sendResult.sessionId;

    let assistantText = '';
    if (sessionId) {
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
    } else {
      assistantText = String(sendResult.response || '').toLowerCase();
    }

    const matched = options.requiredTokensAny.some(token =>
      assistantText.includes(token.toLowerCase())
    );

    if (keepAgent && createdAgentId && sessionId && sessionId !== 'hidden') {
      spawnSync(
        'node',
        [
          'packages/desktop-app/scripts/open-chat-session.js',
          '--agentId',
          createdAgentId,
          '--sessionId',
          sessionId,
          '--mode',
          'voice',
        ],
        { stdio: 'inherit' }
      );
    }

    return {
      name: options.name,
      passed: matched,
      details: matched
        ? `Matched one of: ${options.requiredTokensAny.join(', ')}`
        : `Expected tokens missing from assistant output: ${assistantText.slice(0, 700)}`,
      ...(sessionId ? { sessionId } : {}),
    };
  } finally {
    if (createdAgentId && !keepAgent) {
      await harness.cleanup();
    }
  }
}

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable({ throwOnFailure: true });
  if (!available) {
    throw new Error('Desktop API server is unavailable');
  }

  const skillsResponse = await requestJson<SkillsListResponse>(harness.baseUrl, '/skills');
  const skills = skillsResponse.skills || [];
  const byId = new Map(skills.map(skill => [skill.id, skill]));

  const gmailSkill = byId.get('seed_custom_web_gmail');
  const calendarSkill = byId.get('seed_custom_web_google_calendar');
  if (!gmailSkill) {
    throw new Error('Seeded Gmail skill not found: seed_custom_web_gmail');
  }
  if (!calendarSkill) {
    throw new Error('Seeded Google Calendar skill not found: seed_custom_web_google_calendar');
  }

  assertSkillHasActions(
    gmailSkill,
    ['list_messages', 'search_messages', 'compose_email', 'send_email'],
    'Gmail'
  );
  assertSkillHasActions(
    calendarSkill,
    ['list_events', 'create_event', 'invite_attendees', 'send_invite'],
    'Google Calendar'
  );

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

  const results = [];

  results.push(
    await runSkillCase({
      name: 'gmail_list_and_draft_email',
      skillId: gmailSkill.id,
      query: 'List unread emails and draft an email to Brian Laus with a short project update.',
      requiredTokensAny: ['list_messages', 'search_messages', 'compose_email', 'send_email'],
      provider,
      model,
    })
  );

  results.push(
    await runSkillCase({
      name: 'calendar_invite_brian_laus',
      skillId: calendarSkill.id,
      query:
        'Send a Google Calendar invite to Brian Laus for tomorrow at 3 PM titled Roadmap Review.',
      requiredTokensAny: ['create_event', 'invite_attendees', 'send_invite'],
      provider,
      model,
    })
  );

  const cosSkillId = (process.env.AGLIT_E2E_COS_SKILL_ID || '').trim();
  if (cosSkillId) {
    const cosSkill = byId.get(cosSkillId);
    if (!cosSkill) {
      results.push({
        name: 'cos_case',
        passed: false,
        details: `AGLIT_E2E_COS_SKILL_ID was provided but not found: ${cosSkillId}`,
      });
    } else {
      results.push(
        await runSkillCase({
          name: `cos_case_${cosSkillId}`,
          skillId: cosSkillId,
          query: `Use ${cosSkill.name} for a basic open/navigation task.`,
          requiredTokensAny: ['open', cosSkill.website || cosSkill.name.toLowerCase()],
          provider,
          model,
        })
      );
    }
  } else {
    results.push({
      name: 'cos_case',
      passed: true,
      details: 'Skipped (set AGLIT_E2E_COS_SKILL_ID to run a third COS-specific validation case).',
    });
  }

  const failed = results.filter(result => !result.passed);
  console.log(
    JSON.stringify(
      {
        success: failed.length === 0,
        provider,
        gmailSkillId: gmailSkill.id,
        calendarSkillId: calendarSkill.id,
        cosSkillId: cosSkillId || null,
        results,
      },
      null,
      2
    )
  );

  if (failed.length > 0) {
    process.exit(1);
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
  await harness.cleanup();
  process.exit(1);
});
