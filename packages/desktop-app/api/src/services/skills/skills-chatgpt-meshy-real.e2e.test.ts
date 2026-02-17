/**
 * Real E2E for ChatGPT image cleanup + Meshy generation using Skills.
 *
 * This test is intentionally opt-in because it can consume external credits/time.
 *
 * Run with:
 *   AGLIT_SKILLS_REAL_MESHY_E2E=1 \
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/skills/skills-chatgpt-meshy-real.e2e.test.ts --runInBand
 */

import fs from 'fs';
import path from 'path';

import { TestHarness } from '@aglit-ai/testing';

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

type SkillsListResponse = { success: boolean; skills: GlobalSkillRecord[] };

const TEST_TIMEOUT_MS = 25 * 60 * 1000;
const RUN_REAL_E2E = process.env.AGLIT_SKILLS_REAL_MESHY_E2E === '1';
const KEEP_DEBUG = process.env.AGLIT_E2E_KEEP_DEBUG_CHATS === '1';
const REQUIRE_FULL_ARTIFACTS = process.env.AGLIT_SKILLS_REAL_MESHY_REQUIRE_ARTIFACTS === '1';
const TARGET_AGENT_ID = (process.env.AGLIT_MESHY_E2E_AGENT_ID || 'root-agent').trim();
const IMAGE_PATH = path.resolve(
  process.env.AGLIT_MESHY_E2E_IMAGE_PATH || 'packages/types/assets/branding/icon-source.png'
);

const CANONICAL_CHATGPT_SKILL_ID = 'seed_custom_web_chatgpt';
const CANONICAL_MESHY_SKILL_ID = 'seed_custom_web_meshy_ai';

const requestJson = async <T>(baseUrl: string, route: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${route}: ${body}`);
  }
  return (await response.json()) as T;
};

const isModelPath = (value: string | undefined | null): boolean => {
  if (!value) return false;
  const ext = path.extname(value).toLowerCase();
  return ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.usdz'].includes(ext);
};

const isImagePath = (value: string | undefined | null): boolean => {
  if (!value) return false;
  const ext = path.extname(value).toLowerCase();
  return ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
};

const resolveCanonicalSkills = async (
  harness: TestHarness
): Promise<{ chatgptSkill: GlobalSkillRecord; meshySkill: GlobalSkillRecord }> => {
  const list = await requestJson<SkillsListResponse>(harness.baseUrl, '/skills', { method: 'GET' });
  const skills = list.skills || [];
  const chatgptSkill =
    skills.find(skill => skill.id === CANONICAL_CHATGPT_SKILL_ID) ||
    skills.find(skill => skill.name.trim().toLowerCase() === 'chatgpt');
  const meshySkill =
    skills.find(skill => skill.id === CANONICAL_MESHY_SKILL_ID) ||
    skills.find(skill => skill.name.trim().toLowerCase() === 'meshy');

  if (!chatgptSkill || !meshySkill) {
    throw new Error(
      `Canonical skills missing. chatgpt=${Boolean(chatgptSkill)} meshy=${Boolean(meshySkill)}`
    );
  }

  return { chatgptSkill, meshySkill };
};

describe('Skills real ChatGPT + Meshy E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  }, 60000);

  afterAll(async () => {
    if (!KEEP_DEBUG) {
      await harness.cleanup();
    }
  });

  it(
    'runs ChatGPT cleanup then reaches Meshy generation flow (and optionally full artifacts)',
    async () => {
      if (!RUN_REAL_E2E) {
        console.log(
          '⚠️ Skipping real ChatGPT+Meshy E2E (set AGLIT_SKILLS_REAL_MESHY_E2E=1 to run).'
        );
        return;
      }
      if (!serverAvailable) {
        throw new Error('Desktop API server unavailable (start dev server first).');
      }
      if (!fs.existsSync(IMAGE_PATH)) {
        throw new Error(`Image path not found: ${IMAGE_PATH}`);
      }

      const { chatgptSkill, meshySkill } = await resolveCanonicalSkills(harness);

      await requestJson<{ success: boolean }>(
        harness.baseUrl,
        `/skills/agent/${encodeURIComponent(TARGET_AGENT_ID)}`,
        {
          method: 'PUT',
          body: JSON.stringify({ skillIds: [chatgptSkill.id, meshySkill.id] }),
        }
      );

      const message = [
        'create a 3d image of this image',
        `Source image absolute path: ${IMAGE_PATH}`,
        'Execute now. Do not stop at planning.',
        'You MUST do ChatGPT cleanup first, then continue to Meshy generation.',
        'Do not start Meshy before the ChatGPT edit attempt is completed.',
        'Required proof: call p1_file action="view" for cleaned PNG and downloaded 3D model.',
        'End with MODEL_PATH=<absolute-path> and STATUS=SUCCESS.',
      ].join('\n');
      const requestedSessionId = `skills-meshy-real-${Date.now()}`;

      const sendResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message,
          agent_id: TARGET_AGENT_ID,
          enable_agent_mode: true,
          await_response: false,
        } as any,
        'root-agent',
        {
          sessionId: requestedSessionId,
          timeout: 180_000,
          reason: 'Real skills E2E: ChatGPT edit + Meshy generate',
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
      if (sessionId !== requestedSessionId) {
        throw new Error(`Expected requested sessionId ${requestedSessionId} but got ${sessionId}`);
      }

      const deadline = Date.now() + 18 * 60 * 1000;
      let sawChatgpt = false;
      let sawMeshy = false;
      let foundImagePath: string | null = null;
      let foundImageViewPath: string | null = null;
      let foundModelPath: string | null = null;
      let foundModelViewPath: string | null = null;
      let assistantText = '';
      const noProgressDeadline = Date.now() + 90_000;
      let sawDebuggerConflict = false;
      let meshyAfterChatgpt = false;

      while (Date.now() < deadline) {
        const chat = await harness.getChat(sessionId, {
          agentId: TARGET_AGENT_ID,
          timeoutMs: 120000,
          attempts: 4,
        });
        const executions = Array.isArray(chat.conversation.toolExecutions)
          ? chat.conversation.toolExecutions
          : [];

        if (executions.length === 0 && Date.now() > noProgressDeadline) {
          throw new Error(
            `No tool execution started within 90s. sessionId=${sessionId} assistant=${assistantText.slice(0, 400)}`
          );
        }

        for (const exec of executions) {
          const args = (exec.arguments || {}) as Record<string, any>;
          const result = (exec.result || {}) as Record<string, any>;
          const execText = JSON.stringify({
            toolName: exec.toolName,
            arguments: args,
            result,
            response: (exec as any).response || '',
            content: (exec as any).content || '',
          }).toLowerCase();

          if (exec.toolName === 'p1_browser' && args.action === 'navigate') {
            const url = String(args.url || result.url || '').toLowerCase();
            if (url.includes('chatgpt.com')) sawChatgpt = true;
            if (url.includes('meshy.ai')) {
              sawMeshy = true;
              if (sawChatgpt) {
                meshyAfterChatgpt = true;
              }
            }
          }

          if (execText.includes('another debugger is already attached')) {
            sawDebuggerConflict = true;
          }

          if (exec.toolName === 'p1_browser') {
            const maybePath =
              (result?._meta?.filePath as string | undefined) ||
              (result?.filePath as string | undefined);
            if (isModelPath(maybePath)) foundModelPath = maybePath;
            if (isImagePath(maybePath)) foundImagePath = maybePath;
          }

          if (exec.toolName === 'p1_file' && args.action === 'view') {
            const filePath = String(args.file_path || args.filePath || '');
            if (isModelPath(filePath)) foundModelViewPath = filePath;
            if (isImagePath(filePath)) foundImageViewPath = filePath;
          }
        }

        assistantText = (chat.conversation.messages || [])
          .filter(msg => msg.role === 'assistant')
          .map(msg => (typeof msg.content === 'string' ? msg.content : ''))
          .join('\n');

        const modelCandidate = foundModelViewPath || foundModelPath;
        const imageCandidate = foundImageViewPath || foundImagePath;

        if (meshyAfterChatgpt && !REQUIRE_FULL_ARTIFACTS) {
          // Meshy was reached after ChatGPT in a real run. This is the smoke criterion.
          return;
        }

        if (
          modelCandidate &&
          imageCandidate &&
          foundImageViewPath &&
          foundModelViewPath &&
          fs.existsSync(modelCandidate) &&
          fs.existsSync(imageCandidate)
        ) {
          const modelStat = fs.statSync(modelCandidate);
          const imageStat = fs.statSync(imageCandidate);
          if (modelStat.size > 1024 && imageStat.size > 1024) {
            expect(sawChatgpt).toBe(true);
            expect(sawMeshy).toBe(true);
            return;
          }
        }

        if (/not signed in|login required|onboarding|credits|blocked/i.test(assistantText)) {
          throw new Error(`Blocked by auth/onboarding/credits. sessionId=${sessionId}`);
        }

        await new Promise(resolve => setTimeout(resolve, 5000));
      }

      throw new Error(
        `Timed out waiting for ${REQUIRE_FULL_ARTIFACTS ? 'full artifact proof' : 'Meshy-after-ChatGPT reach'}. sawChatgpt=${sawChatgpt} sawMeshy=${sawMeshy} meshyAfterChatgpt=${meshyAfterChatgpt} debuggerConflict=${sawDebuggerConflict} image=${foundImageViewPath || foundImagePath || 'none'} model=${foundModelViewPath || foundModelPath || 'none'} assistant=${assistantText.slice(0, 1200).replace(/\s+/g, ' ')}`
      );
    },
    TEST_TIMEOUT_MS
  );
});
