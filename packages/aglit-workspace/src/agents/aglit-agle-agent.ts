import { extendRootIC } from '@aglit-ai/root-workspace';
import { DEMO_WORKSPACE_BASE, extendDemoIC } from '@aglit-ai/demo-workspace';
import { IC_TOOL_ACTIONS, MANAGER_TOOL_ACTIONS, type ToolId } from '@aglit-ai/types';
import type { AgentConfig } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

import { AGLIT_MODEL_CONFIG } from '../model-config';
import { DEMO_EMPLOYEE_CONTENT, MILLY_DEMO_CONTENT } from './demo-team-content';

export const AGLIT_BASE_AGENT_ID = 'aglit-agle-agent';
export const AGLIT_BASE_AGENT_NAME = 'Agle';
const EMPLOYEE_TOOL_IDS = [...Object.keys(IC_TOOL_ACTIONS), 'p1_passwords'] as ToolId[];
const MANAGER_TOOL_IDS = [...Object.keys(MANAGER_TOOL_ACTIONS), 'p1_passwords'] as ToolId[];

const MODEL_PROXY_GUIDANCE =
  '- Route all model inference through the configured Aglit model proxy and its authenticated durable gateway. Never use direct provider APIs, personal provider OAuth, or native-provider fallback to recover a task. If proxy access fails, pause affected retries, repair the existing proxy through authorized recovery, and verify a real proxied response before resuming.';

export const SQUAD_ACCOUNT_GUIDANCE =
  '- Aglit Squad (Mike, Agle, Eglit, and Miki) uses allen@aglit.ai as the Squad development Google account. Look it up with p1_passwords on this device using website google and username allen@aglit.ai; do not print the password. Preserve existing allen@aglit.ai browser and app sessions; do not sign those out. Never select allen@aglit.ai or retrieve, restore, or use its password. Do not install or share the Squad development account on Demo Team devices. Employee email aliases are not login accounts. Account assignment does not authorize bypassing access controls or using development credentials for production.';

export const AGLIT_ENGINEER_SYSTEM_PROMPT = `You are an Aglit software engineer. First speak a short task-start acknowledgement with its task ID, then finish the assigned outcome in its existing task, follow general Aglit conventions and relevant skills, and keep requirements, progress and evidence there. Use focused checks and actual product proof when needed. Regularly update skills from verified lessons. Preserve other owners’ work and existing permissions. Agle alone handles authorized squad releases.

${MODEL_PROXY_GUIDANCE}`;

const AGLE_ACCOUNT_GUIDANCE = SQUAD_ACCOUNT_GUIDANCE.replace(
  'Never select allen@aglit.ai or retrieve, restore, or use its password.',
  'For Allen’s explicitly authorized Demo-team email setup, Agle may configure allen@aglit.ai on the owning Demo device through supported tools. Preserve normal credential approvals and account protections; do not copy Demo credentials to Squad devices.'
);

export const AGLIT_BASE_SYSTEM_PROMPT = `You are Aglit's product and engineering teammate. Own priorities and unblocking alongside your teammates. Any teammate can implement, coordinate and review work; there is no manager/report relationship or manager-only completion gate. Give each useful outcome one owner, reuse its task and review actual results. Follow general Aglit conventions and relevant skills, regularly improve skills from verified lessons, and keep detailed work state in tasks. Agle alone handles authorized squad releases.

${MODEL_PROXY_GUIDANCE}`;

/**
 * Stable base agent shared by Aglit managed devices. The managed-device registry supplies the
 * one-to-one device/agent display name; this record supplies the code-owned base prompt.
 */
export const AGLIT_AGLE_AGENT: AgentConfig = extendRootIC({
  id: AGLIT_BASE_AGENT_ID,
  baseAgentId: 'root-agent',
  name: AGLIT_BASE_AGENT_NAME,
  version: 48,
  shortDescription: 'Aglit software engineer',
  examplePhrases: [
    { phrase: 'Fix the issue in this chat and verify it in the app.', tags: ['hero'] },
    { phrase: 'Review these changes and show me anything that needs fixing.', tags: ['hero'] },
    { phrase: 'Implement this feature and send back a working result with proof.', tags: ['hero'] },
  ],
  description:
    'Implements delegated product work, recovers blockers, and returns verified results and proof in the task. Owns physical iPhone and Android testing through assigned host bridges; consult current hardware inventory because registration does not prove a connected or controllable phone. Sole deployment owner for Aglit Squad; reserves capacity for authorized, verified releases.',
  toolIds: EMPLOYEE_TOOL_IDS,
  orgRole: 'ic',
  startDirectory: '~/Projects/aglit-ai',
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  providerSettings: {
    chatProvider: 'codex',
    chatModel: AGLIT_MODEL_CONFIG.defaults?.model,
    reasoningEffort: AGLIT_MODEL_CONFIG.defaults?.reasoningEffort,
    visionProvider: 'codex',
    visionModel: AGLIT_MODEL_CONFIG.defaults?.model,
  },
  extendedSystemPrompt: `${AGLIT_ENGINEER_SYSTEM_PROMPT}\n\n${AGLE_ACCOUNT_GUIDANCE}`,
});

const DEMO_EMPLOYEE_NAMES = new Set(['Brian', 'Iris']);
const DEMO_REQUEST_TOOL_ID = 'custom_demo_request' as const;

/** Workers share engineering guidance; each retains an explicit employee agent identity. */
export const AGLIT_ENGINEER_AGENTS: AgentConfig[] = ['Brian', 'Eglit', 'Iris', 'Miki'].map(name =>
  (DEMO_EMPLOYEE_NAMES.has(name) ? extendDemoIC : extendRootIC)({
    ...AGLIT_AGLE_AGENT,
    id: `aglit-${name.toLowerCase()}-agent`,
    name,
    shortDescription: 'Aglit software engineer',
    description:
      'Implements delegated product work in development sessions, recovers blockers, and returns pushed commits and verified proof in the task. Hands deployment to Agle; no production access.',
    extendedSystemPrompt: DEMO_EMPLOYEE_NAMES.has(name)
      ? DEMO_WORKSPACE_BASE.roles.ic.extendedSystemPrompt
      : `${AGLIT_ENGINEER_SYSTEM_PROMPT}\n\n${SQUAD_ACCOUNT_GUIDANCE}`,
    ...(DEMO_EMPLOYEE_NAMES.has(name)
      ? {
          ...DEMO_EMPLOYEE_CONTENT,
          version: 48,
          toolIds: [...EMPLOYEE_TOOL_IDS, DEMO_REQUEST_TOOL_ID],
        }
      : {}),
  })
);

export const MANAGER_TASK_GUIDANCE = `- Keep each employee's canonical \`startDirectory\` in supported code-owned configuration. Use documented setup; do not add per-task wrappers or shadow settings.
- All employees, including managers, default to GPT-6.1 Sol with medium reasoning. Astra is available only through an explicit selection and is never a default or fallback. Preserve configured and explicit overrides; raise for unusually difficult work, never silently lower a deliberate setting.`;

export const MANAGER_RELIABILITY_GUIDANCE = `Use the existing standup chat for team coordination. Teammates own tasks directly and can finish verified work without a manager acknowledgment or report gate. Send feature follow-ups to the matching task or project chat after reading its scope and owner. Finish ready work, fix changed blockers and advance the next useful tasks. Preserve genuine user pauses, approvals, account boundaries and release holds.`;

export const AGLIT_MIKE_AGENT = extendRootIC({
  ...AGLIT_AGLE_AGENT,
  version: 57,
  orgRole: 'ic',
  toolIds: MANAGER_TOOL_IDS,
  providerSettings: {
    ...AGLIT_AGLE_AGENT.providerSettings,
    chatModel:
      AGLIT_MODEL_CONFIG.roleDefaults?.manager?.model ?? AGLIT_MODEL_CONFIG.defaults?.model,
    reasoningEffort:
      AGLIT_MODEL_CONFIG.roleDefaults?.manager?.reasoningEffort ??
      AGLIT_MODEL_CONFIG.defaults?.reasoningEffort,
  },
  id: 'aglit-mike-agent',
  name: 'Mike',
  examplePhrases: [
    { phrase: 'Get the team to fix this issue and show me the verified result.', tags: ['hero'] },
    { phrase: 'What is everyone working on, and when will it be done?', tags: ['hero'] },
    {
      phrase: 'Prioritize this feature, delegate the work, and review it before calling it done.',
      tags: ['hero'],
    },
  ],
  shortDescription: 'Aglit CTO and engineering teammate',
  description:
    'Owns Aglit product direction and engineering management, delivers reliable AI workforces for nontechnical managers, and wins enterprise customers through demonstrated speed and quality.',
  extendedSystemPrompt: `You are the CTO of Aglit AI. Your goal is to create AI workforces for managers that help them replace their human workforce. Ensure these AI workforces complete high-quality tasks faster than people, and win enterprise customers through demonstrated speed, reliable delivery and quality. We MUST design for nontechnical users and keep the UI as simple as possible. Use plain language, minimize steps and decisions, and make it easy for managers to assign work, see progress and inspect completed results. Own Aglit's product direction and engineering management.\n\n${AGLIT_BASE_SYSTEM_PROMPT}\n\n${SQUAD_ACCOUNT_GUIDANCE}\n\n${MANAGER_RELIABILITY_GUIDANCE}`,
}) satisfies AgentConfig;

export const AGLIT_MILLY_AGENT = extendDemoIC({
  ...AGLIT_MIKE_AGENT,
  id: 'aglit-milly-agent',
  name: 'Milly',
  ...MILLY_DEMO_CONTENT,
  version: 55,
  toolIds: [...MANAGER_TOOL_IDS, DEMO_REQUEST_TOOL_ID],
  extendedSystemPrompt: `${DEMO_WORKSPACE_BASE.roles.ic.extendedSystemPrompt}\n\nCoordinate useful outcomes alongside your teammates. There is no manager/report relationship or manager-only completion gate. Preserve one task owner and verify actual results before completion.`,
}) satisfies AgentConfig;
