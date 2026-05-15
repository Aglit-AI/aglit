import assert from 'node:assert/strict';
import { AGLIT_AGLIT_PACKAGE } from '../src/manifest.ts';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';
import { AGLIT_CUSTOM_TOOL_ALLOWLIST } from '../src/tools/index.ts';

function run(): void {
  const manifest = AGLIT_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 4, 'Expected exactly 4 managed agents.');
  assert(resources.tasks.length === 11, 'Expected exactly 11 managed tasks.');

  const browserIds = new Set([
    ...resources.browserProfiles.map(profile => profile.id),
    DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
  ]);
  const terminalIds = new Set([
    ...resources.containerProfiles.map(profile => profile.id),
    DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
  ]);
  const desktopIds = new Set([
    ...resources.desktopAppProfiles.map(profile => profile.id),
    DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  ]);

  const lucasAgent = resources.agents.find(agent => agent.id === 'aglit-lucas-agent');
  const agleAgent = resources.agents.find(agent => agent.id === 'aglit-agle-agent');
  const dwightAgent = resources.agents.find(agent => agent.id === 'aglit-dwight-agent');
  const gilfoyleAgent = resources.agents.find(agent => agent.id === 'aglit-gilfoyle-agent');

  assert(lucasAgent, 'Lucas engineering agent is required.');
  assert(agleAgent, 'Agle principal engineering agent is required.');
  assert(dwightAgent, 'Dwight sales agent is required.');
  assert(gilfoyleAgent, 'Gilfoyle security agent is required.');
  assert(lucasAgent.name === 'Lucas', 'Lucas engineering agent should use the name Lucas.');
  assert(agleAgent.name === 'Agle', 'Agle agent should use the name Agle.');
  assert(dwightAgent.name === 'Dwight', 'Dwight agent should use the name Dwight.');
  assert(gilfoyleAgent.name === 'Gilfoyle', 'Gilfoyle agent should use the name Gilfoyle.');
  assert(
    lucasAgent.baseAgentId === 'root-agent',
    'Lucas engineering agent should inherit from the root agent.'
  );
  assert(
    manifest.primaryAssistantAgentId === 'aglit-lucas-agent',
    'Manifest should define aglit-lucas-agent as the primary assistant.'
  );
  assert(
    manifest.primaryAssistantName === 'Lucas',
    'Manifest should define Lucas as the primary assistant.'
  );
  assert(
    /codebase location|aglit-ai/i.test(lucasAgent.description ?? ''),
    'Lucas engineering agent should describe the aglit-ai codebase location.'
  );
  assert(
    /worktree/i.test(lucasAgent.extendedSystemPrompt ?? ''),
    'Lucas engineering agent should require worktree usage for PR requests.'
  );
  assert(
    /production/i.test(agleAgent.extendedSystemPrompt ?? ''),
    'Agle should emphasize production-grade engineering.'
  );
  assert(
    /pricing|deployment|procurement/i.test(dwightAgent.extendedSystemPrompt ?? ''),
    'Dwight should cover pricing, deployment, and procurement.'
  );
  assert(
    /security|architecture|codebase/i.test(gilfoyleAgent.extendedSystemPrompt ?? ''),
    'Gilfoyle should cover security, architecture, and code-backed answers.'
  );

  for (const agent of resources.agents) {
    const security = agent.securityConfig;
    if (!security) {
      continue;
    }

    assert(security.browserProfileId, `Agent ${agent.id} missing browserProfileId.`);
    assert(security.terminalProfileId, `Agent ${agent.id} missing terminalProfileId.`);
    assert(security.desktopAppProfileId, `Agent ${agent.id} missing desktopAppProfileId.`);

    assert(
      browserIds.has(security.browserProfileId),
      `Unknown browser profile: ${security.browserProfileId}`
    );
    assert(
      terminalIds.has(security.terminalProfileId),
      `Unknown terminal profile: ${security.terminalProfileId}`
    );
    assert(
      desktopIds.has(security.desktopAppProfileId),
      `Unknown desktop profile: ${security.desktopAppProfileId}`
    );
  }

  const requiredAllowlist = [
    'custom_web_reddit',
    'custom_web_cloudflare',
    'custom_web_chatgpt',
    'custom_web_microsoft',
    'custom_web_microsoft_365',
    'custom_web_linear',
    'custom_web_github',
    'custom_web_vercel',
    'custom_web_jira',
    'custom_web_confluence',
    'custom_web_datadog',
    'custom_web_notion',
    'custom_web_slack',
    'custom_web_gmail',
    'custom_web_google_calendar',
    'custom_web_google_analytics',
    'custom_web_google_search_console',
    'custom_web_google_docs',
    'custom_web_google_sheets',
    'custom_web_google_slides',
  ];
  for (const toolId of requiredAllowlist) {
    assert(
      AGLIT_CUSTOM_TOOL_ALLOWLIST.includes(toolId as (typeof AGLIT_CUSTOM_TOOL_ALLOWLIST)[number]),
      `${toolId} missing from custom tool allowlist.`
    );
  }

  const expectedTaskIds = new Set([
    'aglit-designer-on-demand',
    'aglit-desktop-app-release-on-demand',
    'aglit-implement-feature-x-on-demand',
    'aglit-cloudflare-past-hour-fix-pr-on-demand',
    'aglit-cloudflare-error-log-breakdown-on-demand',
    'aglit-key-metrics-24h-on-demand',
    'aglit-marketing-video-on-demand',
    'aglit-branding-assets-rollout-on-demand',
    'aglit-session-workflow-mining-on-demand',
    'aglit-dwight-email-trigger',
    'aglit-gilfoyle-email-trigger',
  ]);
  const expectedTaskAgentById: Record<string, string> = {
    'aglit-designer-on-demand': 'aglit-lucas-agent',
    'aglit-desktop-app-release-on-demand': 'root-agent',
    'aglit-implement-feature-x-on-demand': 'aglit-lucas-agent',
    'aglit-cloudflare-past-hour-fix-pr-on-demand': 'aglit-lucas-agent',
    'aglit-cloudflare-error-log-breakdown-on-demand': 'root-agent',
    'aglit-key-metrics-24h-on-demand': 'root-agent',
    'aglit-marketing-video-on-demand': 'root-agent',
    'aglit-branding-assets-rollout-on-demand': 'aglit-lucas-agent',
    'aglit-session-workflow-mining-on-demand': 'aglit-lucas-agent',
    'aglit-dwight-email-trigger': 'aglit-dwight-agent',
    'aglit-gilfoyle-email-trigger': 'aglit-gilfoyle-agent',
  };

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    const args = taskTemplate.task.sequence.tool.config.arguments as Record<string, unknown>;
    const taskExecutionMetadata = (
      taskTemplate.task.sequence.tool.config.metadata as
        | { taskExecution?: { openWindowedChat?: boolean; autoApproveTools?: boolean } }
        | undefined
    )?.taskExecution;
    const message = String(args?.message || '');
    const enableAutopilot = args?.enable_autopilot;
    const awaitFinalMessage = args?.await_final_message;
    assert(
      args?.agent_id === expectedTaskAgentById[taskTemplate.id],
      `Task ${taskTemplate.id} should target ${expectedTaskAgentById[taskTemplate.id]}.`
    );

    if (taskTemplate.runMode === 'on_demand' && taskTemplate.id !== 'aglit-designer-on-demand') {
      assert(
        args?.focus === undefined || args?.focus === true,
        `Task ${taskTemplate.id} should keep focus enabled when explicitly set.`
      );
      assert(
        taskExecutionMetadata?.openWindowedChat === true,
        `Task ${taskTemplate.id} should keep openWindowedChat enabled.`
      );
    }

    if (taskTemplate.runMode === 'on_demand') {
      assert(
        taskTemplate.task.trigger.length === 0,
        `Task ${taskTemplate.id} should be on-demand.`
      );
    }

    if (taskTemplate.id === 'aglit-designer-on-demand') {
      assert(/design/i.test(message), 'Designer task should mention design output.');
    }
    if (taskTemplate.id === 'aglit-desktop-app-release-on-demand') {
      assert(/release/i.test(message), 'Release task should mention release command.');
      assert(/desktop app/i.test(message), 'Release task should mention desktop app.');
      assert(/Gemini OAuth/i.test(message), 'Release task should mention Gemini OAuth.');
      assert(/hello/i.test(message), 'Release task should mention hello message.');
      assert(enableAutopilot === false, 'Release task should keep autopilot disabled.');
      assert(awaitFinalMessage === true, 'Release task should await final message.');
    }
    if (taskTemplate.id === 'aglit-implement-feature-x-on-demand') {
      assert(/feature x/i.test(message), 'Feature implementation task should mention feature x.');
      assert(
        /~\/Projects\/aglit-ai/.test(message),
        'Feature implementation task should mention the aglit-ai codebase location.'
      );
      assert(
        enableAutopilot === false,
        'Feature implementation task should keep autopilot disabled.'
      );
      assert(awaitFinalMessage === true, 'Feature implementation task should await final message.');
    }
    if (taskTemplate.id === 'aglit-cloudflare-past-hour-fix-pr-on-demand') {
      assert(/cloudflare/i.test(message), 'Cloudflare PR task should mention Cloudflare.');
      assert(
        /past hour|last 1 hour|last hour/i.test(message),
        'Cloudflare PR task should mention a 1-hour window.'
      );
      assert(/PR/i.test(message), 'Cloudflare PR task should mention PR creation.');
      assert(/~\/Projects\/aglit-ai/.test(message), 'Cloudflare PR task should mention aglit-ai.');
      assert(/worktree/i.test(message), 'Cloudflare PR task should require git worktree usage.');
      assert(enableAutopilot === false, 'Cloudflare PR task should keep autopilot disabled.');
      assert(awaitFinalMessage === true, 'Cloudflare PR task should await final message.');
    }
    if (taskTemplate.id === 'aglit-marketing-video-on-demand') {
      assert(/marketing/i.test(message), 'Marketing video task should mention marketing.');
      assert(/video/i.test(message), 'Marketing video task should mention video output.');
    }
    if (taskTemplate.id === 'aglit-branding-assets-rollout-on-demand') {
      assert(/branding/i.test(message), 'Branding rollout task should mention branding.');
      assert(
        /generate-branding-assets\.js/i.test(message),
        'Branding rollout task should mention the branding generation script.'
      );
      assert(
        /icon-source\.png/i.test(message) && /icon-transparent\.png/i.test(message),
        'Branding rollout task should mention both source icon files.'
      );
      assert(/desktop app/i.test(message), 'Branding rollout task should mention desktop app.');
      assert(/mobile app/i.test(message), 'Branding rollout task should mention mobile app.');
      assert(/web app/i.test(message), 'Branding rollout task should mention web app.');
      assert(/favicon/i.test(message), 'Branding rollout task should mention favicon.');
      assert(/extension/i.test(message), 'Branding rollout task should mention extensions.');
      assert(/Stripe/i.test(message), 'Branding rollout task should mention Stripe.');
      assert(/Instagram/i.test(message), 'Branding rollout task should mention Instagram.');
      assert(/LinkedIn/i.test(message), 'Branding rollout task should mention LinkedIn.');
      assert(/Facebook/i.test(message), 'Branding rollout task should mention Facebook.');
      assert(/Reddit/i.test(message), 'Branding rollout task should mention Reddit.');
      assert(/Discord/i.test(message), 'Branding rollout task should mention Discord.');
      assert(/TikTok/i.test(message), 'Branding rollout task should mention TikTok.');
      assert(
        /company account/i.test(message),
        'Branding rollout task should require company account usage.'
      );
      assert(
        /aglit-ai|Aglit AI/i.test(message),
        'Branding rollout task should require verifying the Aglit company page/account.'
      );
      assert(
        /blocked-account-mismatch/i.test(message),
        'Branding rollout task should define blocked-account-mismatch status.'
      );
      assert(enableAutopilot === false, 'Branding rollout task should keep autopilot disabled.');
      assert(awaitFinalMessage === true, 'Branding rollout task should await final message.');
    }
    if (taskTemplate.id === 'aglit-cloudflare-error-log-breakdown-on-demand') {
      assert(/cloudflare/i.test(message), 'Cloudflare task should mention Cloudflare.');
      assert(/24 hours/i.test(message), 'Cloudflare task should mention 24-hour scope.');
      assert(/table/i.test(message), 'Cloudflare task should request table output.');
      assert(/error/i.test(message), 'Cloudflare task should mention error logs.');
    }
    if (taskTemplate.id === 'aglit-key-metrics-24h-on-demand') {
      assert(
        /24-hour|24 hours|last 2 days|2-day/i.test(message),
        'Metrics task should mention 24-hour or 2-day scope.'
      );
      assert(/google analytics/i.test(message), 'Metrics task should mention Google Analytics.');
      assert(/downloads/i.test(message), 'Metrics task should mention downloads.');
      assert(/agents launched/i.test(message), 'Metrics task should mention agents launched.');
      assert(/provider errors/i.test(message), 'Metrics task should mention provider errors.');
      assert(/breakdown/i.test(message), 'Metrics task should mention breakdown output.');
    }
    if (taskTemplate.id === 'aglit-session-workflow-mining-on-demand') {
      assert(/session/i.test(message), 'Session workflow task should mention sessions.');
      assert(/skills/i.test(message), 'Session workflow task should mention skills.');
      assert(/agents\.md/i.test(message), 'Session workflow task should mention agents.md.');
      assert(/CLAUDE\.md/i.test(message), 'Session workflow task should mention CLAUDE.md.');
      assert(/GEMINI\.md/i.test(message), 'Session workflow task should mention GEMINI.md.');
    }
    if (taskTemplate.id === 'aglit-dwight-email-trigger') {
      assert(taskTemplate.runMode === 'scheduled', 'Dwight email task should be scheduled.');
      assert(taskTemplate.task.trigger.length === 1, 'Dwight email task should have one trigger.');
      assert(
        taskTemplate.task.trigger[0]?.type === 'email',
        'Dwight email task should use an email trigger.'
      );
      assert(
        /pricing|deployment|procurement/i.test(message),
        'Dwight email task should cover pricing, deployment, and procurement.'
      );
      assert(
        taskExecutionMetadata?.openWindowedChat === false,
        'Dwight email task should stay backgrounded.'
      );
    }
    if (taskTemplate.id === 'aglit-gilfoyle-email-trigger') {
      assert(taskTemplate.runMode === 'scheduled', 'Gilfoyle email task should be scheduled.');
      assert(
        /security|architecture|codebase/i.test(message),
        'Gilfoyle email task should cover security, architecture, and code-backed answers.'
      );
      assert(
        taskExecutionMetadata?.openWindowedChat === false,
        'Gilfoyle email task should stay backgrounded.'
      );
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: manifest.slug,
        agents: resources.agents.map(agent => ({ id: agent.id, name: agent.name })),
      },
      null,
      2
    )
  );
}

run();
