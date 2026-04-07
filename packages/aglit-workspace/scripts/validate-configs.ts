import assert from 'node:assert/strict';
import { AGLIT_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { AGLIT_PROFILE_IDS } from '../dist/src/profiles/index.js';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';
import { AGLIT_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';

function run(): void {
  const manifest = AGLIT_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 6, 'Expected exactly 6 managed agents.');
  assert(resources.tasks.length === 9, 'Expected exactly 9 managed on-demand tasks.');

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

  const cloudflareAgent = resources.agents.find(
    agent => agent.id === 'aglit-cloudflare-security-agent'
  );
  const redditAgent = resources.agents.find(agent => agent.id === 'aglit-reddit-moderation-agent');
  const anaAgent = resources.agents.find(agent => agent.id === 'aglit-ana-agent');
  const lucasAgent = resources.agents.find(agent => agent.id === 'aglit-lucas-agent');
  const gizmoAgent = resources.agents.find(agent => agent.id === 'aglit-gizmo-agent');
  const agleAgent = resources.agents.find(agent => agent.id === 'aglit-agle-agent');

  assert(cloudflareAgent, 'Cloudflare security agent is required.');
  assert(redditAgent, 'Reddit moderation agent is required.');
  assert(anaAgent, 'Ana data analyst agent is required.');
  assert(lucasAgent, 'Lucas engineering agent is required.');
  assert(gizmoAgent, 'Gizmo engineering agent is required.');
  assert(agleAgent, 'Agle principal engineering agent is required.');
  assert(
    cloudflareAgent.name === 'Ethan',
    'Cloudflare security agent should use human name Ethan.'
  );
  assert(redditAgent.name === 'Maya', 'Reddit moderation agent should use human name Maya.');
  assert(anaAgent.name === 'Ana', 'Ana data analyst agent should use name Ana.');
  assert(
    lucasAgent.name === 'Lucas (Aglit)',
    'Lucas engineering agent should use branded name Lucas (Aglit).'
  );
  assert(gizmoAgent.name === 'Gizmo', 'Gizmo engineering agent should use name Gizmo.');
  assert(gizmoAgent.hidden === false, 'Gizmo engineering agent should be visible (hidden=false).');
  assert(agleAgent.name === 'Agle', 'Agle principal engineering agent should use the name Agle.');
  assert(
    agleAgent.baseAgentId === 'root-agent',
    'Agle principal engineering agent should inherit from root-agent.'
  );
  assert(
    manifest.primaryAssistantAgentId === 'aglit-agle-agent',
    'Manifest should define aglit-agle-agent as the primary assistant.'
  );
  assert(
    manifest.primaryAssistantName === 'Agle',
    'Manifest should define Agle as the primary assistant.'
  );
  assert(
    /spreadsheets|sql|tableau|microsoft|google/i.test(anaAgent.shortDescription ?? ''),
    'Ana data analyst agent shortDescription should cover spreadsheets, SQL, and BI tooling.'
  );
  assert(
    /p1_mcp/i.test(anaAgent.systemPrompt ?? ''),
    'Ana data analyst agent should require p1_mcp for SQL connector workflows.'
  );
  assert(
    /tableau/i.test(anaAgent.systemPrompt ?? ''),
    'Ana data analyst agent should include Tableau workflow guidance.'
  );
  assert(
    /google/i.test(anaAgent.systemPrompt ?? '') && /microsoft/i.test(anaAgent.systemPrompt ?? ''),
    'Ana data analyst agent should include Google and Microsoft workflow guidance.'
  );
  assert(
    /p1_todo/i.test(anaAgent.systemPrompt ?? ''),
    'Ana data analyst agent should require p1_todo usage for multi-step workflows.'
  );
  assert(
    /~\/Projects\/aglit-ai/.test(agleAgent.description ?? ''),
    'Agle principal engineering agent should describe the aglit-ai codebase location.'
  );
  assert(
    /desktop|browser/i.test(gizmoAgent.shortDescription ?? ''),
    'Gizmo engineering agent shortDescription should cover desktop and browser tool creation.'
  );
  assert(
    /worktree/i.test(agleAgent.systemPrompt ?? ''),
    'Agle principal engineering agent should require worktree usage for PR requests.'
  );
  assert(
    /end-to-end|e2e/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should require E2E validation in the system prompt.'
  );
  assert(
    /github pr/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should require GitHub PR output in the system prompt.'
  );
  assert(
    /live frames/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should require live-frame debugging for custom tool failures.'
  );
  assert(
    /Required E2E tracks/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should define the required E2E validation tracks.'
  );
  assert(
    /500 lines/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should enforce a 500-line file size quality rule.'
  );
  assert(
    /auth|access control/i.test(gizmoAgent.systemPrompt ?? ''),
    'Gizmo engineering agent should enforce auth/access-control safeguards.'
  );
  assert(
    cloudflareAgent.providerSettings?.avatarModel === 'avatar-sample-c',
    'Cloudflare security agent should use default male VRM avatar.'
  );
  assert(
    redditAgent.providerSettings?.avatarModel === 'avatar-sample-a',
    'Reddit moderation agent should use default female VRM avatar.'
  );
  assert(
    cloudflareAgent.securityConfig?.browserProfileId === AGLIT_PROFILE_IDS.cloudflareBrowser,
    'Cloudflare security agent must use the Cloudflare restricted browser profile.'
  );
  assert(
    redditAgent.securityConfig?.browserProfileId === AGLIT_PROFILE_IDS.redditBrowser,
    'Reddit moderation agent must use the Reddit restricted browser profile.'
  );
  assert(
    !lucasAgent.securityConfig,
    'Lucas engineering agent should not enforce profile constraints.'
  );
  assert(anaAgent.securityConfig, 'Ana data analyst agent should define securityConfig.');
  assert(
    anaAgent.securityConfig?.browserProfileId === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    'Ana data analyst agent should use the unrestricted browser profile.'
  );
  assert(
    anaAgent.securityConfig?.terminalProfileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    'Ana data analyst agent should use the unrestricted terminal profile.'
  );
  assert(
    anaAgent.securityConfig?.desktopAppProfileId ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
    'Ana data analyst agent should use the unrestricted desktop profile.'
  );
  assert(
    anaAgent.startDirectory === '~/Projects/aglit-ai',
    'Ana data analyst agent should start in ~/Projects/aglit-ai.'
  );
  const anaToolIds = new Set(anaAgent.toolIds ?? []);
  const requiredAnaTools = [
    'p1_mcp',
    'p1_todo',
    'p1_terminal',
    'p1_browser',
    'p1_desktop',
    'custom_web_microsoft',
    'custom_web_microsoft_365',
    'custom_web_google_docs',
    'custom_web_google_sheets',
    'custom_web_google_slides',
  ];
  for (const toolId of requiredAnaTools) {
    assert(anaToolIds.has(toolId), `Ana data analyst agent missing required tool: ${toolId}`);
  }
  assert(
    agleAgent.securityConfig,
    'Agle principal engineering agent should define securityConfig.'
  );
  assert(
    agleAgent.securityConfig?.browserProfileId === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    'Agle principal engineering agent should use the unrestricted browser profile.'
  );
  assert(
    agleAgent.securityConfig?.terminalProfileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    'Agle principal engineering agent should use the unrestricted terminal profile.'
  );
  assert(
    agleAgent.securityConfig?.desktopAppProfileId ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
    'Agle principal engineering agent should use the unrestricted desktop profile.'
  );
  assert(
    agleAgent.startDirectory === '~/Projects/aglit-ai',
    'Agle principal engineering agent should start in ~/Projects/aglit-ai.'
  );
  assert(gizmoAgent.securityConfig, 'Gizmo engineering agent should define securityConfig.');
  assert(
    gizmoAgent.securityConfig?.browserProfileId === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    'Gizmo engineering agent should use the unrestricted browser profile.'
  );
  assert(
    gizmoAgent.securityConfig?.terminalProfileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    'Gizmo engineering agent should use the unrestricted terminal profile.'
  );
  assert(
    gizmoAgent.securityConfig?.desktopAppProfileId ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
    'Gizmo engineering agent should use the unrestricted desktop profile.'
  );
  assert(
    gizmoAgent.startDirectory === '~/Projects/aglit-ai',
    'Gizmo engineering agent should start in ~/Projects/aglit-ai.'
  );
  const gizmoToolIds = new Set(gizmoAgent.toolIds ?? []);
  const requiredGizmoTools = [
    'p1_custom',
    'p1_tool',
    'p1_desktop',
    'p1_browser',
    'p1_terminal',
    'custom_web_chatgpt',
    'custom_web_github',
    'custom_web_vercel',
    'custom_web_linear',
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
  ];
  for (const toolId of requiredGizmoTools) {
    assert(gizmoToolIds.has(toolId), `Gizmo engineering agent missing required tool: ${toolId}`);
  }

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
  ]);
  const expectedTaskAgentById: Record<string, string> = {
    'aglit-designer-on-demand': 'aglit-agle-agent',
    'aglit-desktop-app-release-on-demand': 'root-agent',
    'aglit-implement-feature-x-on-demand': 'aglit-agle-agent',
    'aglit-cloudflare-past-hour-fix-pr-on-demand': 'aglit-agle-agent',
    'aglit-cloudflare-error-log-breakdown-on-demand': 'root-agent',
    'aglit-key-metrics-24h-on-demand': 'root-agent',
    'aglit-marketing-video-on-demand': 'root-agent',
    'aglit-branding-assets-rollout-on-demand': 'aglit-agle-agent',
    'aglit-session-workflow-mining-on-demand': 'aglit-agle-agent',
  };

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} must be on_demand.`);
    assert(
      taskTemplate.task.trigger.length === 0,
      `Task ${taskTemplate.id} should have empty trigger for on-demand.`
    );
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

    if (taskTemplate.id !== 'aglit-designer-on-demand') {
      assert(
        args?.focus === undefined || args?.focus === true,
        `Task ${taskTemplate.id} should keep focus enabled when explicitly set.`
      );
      assert(
        taskExecutionMetadata?.openWindowedChat === true,
        `Task ${taskTemplate.id} should keep openWindowedChat enabled.`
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
