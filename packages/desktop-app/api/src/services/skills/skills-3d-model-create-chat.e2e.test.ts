/**
 * Real create-chat E2E for 3D model workflow skills.
 *
 * This test does NOT simulate prompt assembly. It performs an actual chat run:
 * 1) Create a test agent with ${knowledge:recommendedSkills}
 * 2) Create and link global ChatGPT+Meshy skills to that agent
 * 3) Execute p1_chat action=send_message (creates a real chat)
 * 4) Validate response/session content references both skill recipes
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-3d-model-create-chat.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

type TestResult = {
  name: string;
  passed: boolean;
  details?: string;
  error?: string;
};

type GlobalSkillRecord = {
  id: string;
  name: string;
  description: string;
  kind: 'website' | 'app' | 'general';
  website?: string;
  appId?: string;
  tags: string[];
  content: string;
  actions: Array<{
    id: string;
    name: string;
    description: string;
    content: string;
    tags: string[];
  }>;
  agentIds: string[];
  createdAt: string;
  updatedAt: string;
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
const results: TestResult[] = [];
const createdSkillIds: string[] = [];

const TEST_NAME = 'Real create-chat E2E uses linked ChatGPT+Meshy skill recipes';
const USER_QUERY = 'create a 3d image of this image';

const CHATGPT_SKILL_NAME = 'ChatGPT - Prep Image For 3D';
const CHATGPT_SKILL_CONTENT = `# ChatGPT Image Prep Recipe
1. Open https://chatgpt.com
2. Upload the source image
3. Edit image: remove background to transparent PNG and isolate only the subject
4. Download cleaned PNG for downstream 3D generation

Supported action workflows (custom_web_chatgpt parity):
- open: Open ChatGPT workspace
- ask: Send a normal text prompt and read latest assistant response
- generate_image: Ask ChatGPT to generate an image from text prompt
- edit_image: Upload image + prompt, then download edited output
- search_conversations: Find chat by title query
- new_chat: Start a fresh conversation
- open_settings: Open account settings UI
- google_login_assist: Walk through Google login return flow
`;

const MESHY_SKILL_NAME = 'Meshy - Generate 3D Model From Image';
const MESHY_SKILL_CONTENT = `# Meshy 3D Model Recipe
1. Open https://www.meshy.ai/workspace
2. Upload image in the Click / Drag & Drop / Paste Image zone
3. Press Generate
4. Wait for completion, download GLB, and share the created model URL
`;

const SUPPORTED_TEST_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);

const logResult = (result: TestResult): void => {
  results.push(result);
  const icon = result.passed ? '✅' : '❌';
  console.log(`${icon} ${result.name}`);
  if (result.details) {
    console.log(`   ${result.details}`);
  }
  if (result.error) {
    console.log(`   Error: ${result.error}`);
  }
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

const normalizeProviderForTest = (value?: string): 'codex' | 'claude' | 'gemini' | 'qwen' => {
  const normalized = (value || '').trim().toLowerCase();
  if (SUPPORTED_TEST_PROVIDERS.has(normalized)) {
    return normalized as 'codex' | 'claude' | 'gemini' | 'qwen';
  }
  return 'codex';
};

async function runCreateChatE2E(): Promise<void> {
  try {
    const available = await harness.ensureServerAvailable({ throwOnFailure: true });
    if (!available) {
      throw new Error('Desktop API server is unavailable');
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

    // Create agent with explicit macro so we can validate real runtime substitution behavior.
    const agent = await harness.createTestAgent({
      name: 'Skills 3D Create Chat E2E Agent',
      provider,
      model,
      toolIds: ['p1_chat'],
      hidden: true,
      systemPrompt: `You are an assistant running an E2E verification.
Always include a first line that starts exactly with:
RECOMMENDED_SKILLS_CONTEXT:
Then include what you received from the skill macro:
\${knowledge:recommendedSkills}
After that, output exactly two numbered lines:
1) ChatGPT step: quote one concrete step from the ChatGPT recipe.
2) Meshy step: quote one concrete step from the Meshy recipe.
Do not call any tools.`,
    });

    // Create ChatGPT prep skill.
    const createdChatgpt = await requestJson<{ success: boolean; skill: GlobalSkillRecord }>(
      harness.baseUrl,
      '/skills',
      {
        method: 'POST',
        body: JSON.stringify({
          name: CHATGPT_SKILL_NAME,
          description: 'Recipe for cleaning an image in ChatGPT before 3D generation',
          kind: 'website',
          website: 'chatgpt.com',
          tags: [
            'chatgpt',
            'image',
            'image-editing',
            'cleanup',
            'remove-background',
            'transparent-png',
            '3d',
            'image-to-3d',
            'model-prep',
          ],
          content: CHATGPT_SKILL_CONTENT,
          actions: [
            {
              name: 'open',
              description: 'Open ChatGPT workspace',
              content: 'Navigate to https://chatgpt.com and confirm page is ready.',
              tags: ['chatgpt', 'open', 'workspace'],
            },
            {
              name: 'ask',
              description: 'Send a text prompt and capture answer',
              content:
                'Type prompt into composer, submit, wait for assistant completion, and capture latest response text.',
              tags: ['chatgpt', 'ask', 'prompt', 'chat'],
            },
            {
              name: 'generate_image',
              description: 'Generate an image from text prompt',
              content:
                'Send image-generation prompt, wait for render completion, and download generated image.',
              tags: ['chatgpt', 'image', 'generate', 'text-to-image', 'create'],
            },
            {
              name: 'edit_image',
              description: 'Legacy edit_image flow for 3D prep',
              content:
                'Use action=edit_image semantics: upload source image, prompt to remove background to transparent PNG, isolate only subject, remove straps/accessories/text overlays, keep full body visible/centered, normalize to neutral front-facing pose, then download PNG output.',
              tags: [
                'chatgpt',
                'edit_image',
                'image',
                'cleanup',
                'remove-background',
                'transparent-png',
                'isolate-subject',
                '3d',
                'image-to-3d',
              ],
            },
            {
              name: 'search_conversations',
              description: 'Find previous conversation by query',
              content: 'Search sidebar by query and optionally open the first match.',
              tags: ['chatgpt', 'search', 'history', 'conversations'],
            },
            {
              name: 'new_chat',
              description: 'Start a fresh thread',
              content: 'Open a new chat before sending prompt to avoid stale context.',
              tags: ['chatgpt', 'new_chat', 'reset-context'],
            },
            {
              name: 'open_settings',
              description: 'Open account/settings screen',
              content: 'Navigate to profile menu and open settings page.',
              tags: ['chatgpt', 'settings', 'preferences', 'account'],
            },
            {
              name: 'google_login_assist',
              description: 'Assist sign-in with Google OAuth return',
              content:
                'Drive Google account picker/login and return to chatgpt.com continuation URL.',
              tags: ['chatgpt', 'oauth', 'login', 'signin', 'auth'],
            },
          ],
          agentIds: [],
        }),
      }
    );
    createdSkillIds.push(createdChatgpt.skill.id);

    // Create Meshy generation skill.
    const createdMeshy = await requestJson<{ success: boolean; skill: GlobalSkillRecord }>(
      harness.baseUrl,
      '/skills',
      {
        method: 'POST',
        body: JSON.stringify({
          name: MESHY_SKILL_NAME,
          description: 'Recipe for Meshy image-to-3D generation',
          kind: 'website',
          website: 'meshy.ai',
          tags: ['meshy', '3d', 'model', 'image-to-3d', 'generate', 'glb', 'assets'],
          content: MESHY_SKILL_CONTENT,
          actions: [
            {
              name: 'Create 3D model from image',
              description: 'Upload image and generate in Meshy',
              content:
                'Open workspace, upload cleaned image, press Generate, then download GLB and view it.',
              tags: ['create', 'generate', '3d', 'model', 'image', 'image-to-3d', 'upload', 'glb'],
            },
          ],
          agentIds: [],
        }),
      }
    );
    createdSkillIds.push(createdMeshy.skill.id);

    // Link both skills to the agent.
    await requestJson<{ success: boolean }>(
      harness.baseUrl,
      `/skills/agent/${encodeURIComponent(agent.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ skillIds: [createdChatgpt.skill.id, createdMeshy.skill.id] }),
      }
    );

    // Real create-chat flow through p1_chat send_message.
    const sendResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: USER_QUERY,
        await_response: true,
      } as any,
      'root-agent',
      {
        sessionId: null, // Let chat tool create a real session
        timeout: 180000,
        reason: 'E2E create-chat test for linked ChatGPT + Meshy 3D skills',
      }
    );

    if (!sendResult.success) {
      throw new Error(sendResult.error || sendResult.response || 'send_message failed');
    }

    const sessionId =
      (sendResult.rawResult?._meta?.sessionId as string | undefined) || sendResult.sessionId;
    if (!sessionId) {
      throw new Error('No sessionId returned from create-chat send_message flow');
    }

    // Fetch real chat transcript and verify skill context landed in assistant output.
    const chat = (await harness.getChat(sessionId, { agentId: agent.id })) as GetChatResponse;
    const assistantMessages = (chat.conversation.messages || []).filter(
      msg => msg.role === 'assistant'
    );
    const combinedAssistantText = assistantMessages
      .map(msg => (typeof msg.content === 'string' ? msg.content : ''))
      .join('\n')
      .toLowerCase();

    const responseText = (sendResult.response || '').toLowerCase();
    const fullResponseText = [
      sendResult.response || '',
      ...assistantMessages.map(msg => (typeof msg.content === 'string' ? msg.content : '')),
    ].join('\n');
    const fullResponseLower = fullResponseText.toLowerCase();
    const containsChatgpt =
      responseText.includes('chatgpt') || combinedAssistantText.includes('chatgpt');
    const containsMeshy = responseText.includes('meshy') || combinedAssistantText.includes('meshy');
    const containsSkillContextMarker =
      responseText.includes('recommended_skills_context') ||
      combinedAssistantText.includes('recommended_skills_context');
    const includesChatgptRecipeStep =
      fullResponseLower.includes('open https://chatgpt.com') ||
      fullResponseLower.includes('upload the source image') ||
      fullResponseLower.includes('remove background') ||
      fullResponseLower.includes('transparent png') ||
      fullResponseLower.includes('download cleaned png');
    const includesMeshyRecipeStep =
      fullResponseLower.includes('open https://www.meshy.ai/workspace') ||
      fullResponseLower.includes('upload image') ||
      fullResponseLower.includes('press generate') ||
      fullResponseLower.includes('download glb');

    if (!containsChatgpt) {
      throw new Error('Assistant output did not reference ChatGPT skill context');
    }
    if (!containsMeshy) {
      throw new Error('Assistant output did not reference Meshy skill context');
    }
    if (!containsSkillContextMarker) {
      throw new Error('Assistant output did not include RECOMMENDED_SKILLS_CONTEXT marker');
    }
    if (!includesChatgptRecipeStep) {
      throw new Error(
        `Assistant output did not include a concrete ChatGPT recipe step. Output snippet: ${fullResponseText
          .slice(0, 800)
          .replace(/\s+/g, ' ')}`
      );
    }
    if (!includesMeshyRecipeStep) {
      throw new Error(
        `Assistant output did not include a concrete Meshy recipe step. Output snippet: ${fullResponseText
          .slice(0, 800)
          .replace(/\s+/g, ' ')}`
      );
    }

    logResult({
      name: TEST_NAME,
      passed: true,
      details: `provider=${provider}, sessionId=${sessionId}, skillIds=${createdChatgpt.skill.id},${createdMeshy.skill.id}`,
    });
  } catch (error) {
    logResult({
      name: TEST_NAME,
      passed: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function cleanup(): Promise<void> {
  for (const skillId of createdSkillIds) {
    try {
      await requestJson<{ success: boolean }>(
        harness.baseUrl,
        `/skills/${encodeURIComponent(skillId)}`,
        { method: 'DELETE' }
      );
    } catch (error) {
      console.warn(`⚠️ Failed to delete test skill ${skillId} during cleanup:`, error);
    }
  }
  await harness.cleanup();
}

async function main(): Promise<void> {
  console.log('🧪 Skills 3D Create-Chat E2E\n');
  await runCreateChatE2E();

  const passed = results.filter(result => result.passed).length;
  const failed = results.length - passed;
  console.log('\n📊 Summary');
  console.log(`   Passed: ${passed}`);
  console.log(`   Failed: ${failed}`);

  await cleanup();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(async error => {
  console.error('❌ Unhandled failure:', error);
  await cleanup();
  process.exit(1);
});
