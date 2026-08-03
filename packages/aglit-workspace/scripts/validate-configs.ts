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

  assert(
    manifest.workspaceId === '5c380cb04542b8c3a1d56ae108cd7c7d',
    'Aglit workspace must retain the canonical managed workspace ID.'
  );
  assert(resources.agents.length === 1, 'Expected exactly the canonical Agle managed agent.');
  assert(resources.tasks.length === 5, 'Expected exactly 5 managed tasks.');
  assert(
    !resources.agentOverrides || resources.agentOverrides.length === 0,
    'Aglit workspace should not define agent overrides.'
  );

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

  const agleAgent = resources.agents.find(agent => agent.id === 'aglit-agle-agent');

  assert(agleAgent, 'Agle principal engineering agent is required.');
  assert(agleAgent.name === 'Agle', 'Agle agent should use the name Agle.');
  assert(
    agleAgent.baseAgentId === 'root-agent',
    'Agle principal engineering agent should inherit from the root agent.'
  );
  assert(
    Array.isArray(agleAgent.toolIds) && agleAgent.toolIds.length === 0,
    'Agle must not define its own tool IDs; it should inherit the root-agent tool set.'
  );
  assert(
    manifest.primaryAssistantAgentId === 'aglit-agle-agent',
    'Manifest should define aglit-agle-agent as the primary assistant.'
  );
  assert(
    manifest.primaryAssistantName === 'Agle',
    'Manifest should define Agle as the primary assistant.'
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
    'aglit-managed-device-canary-qa-on-demand',
    'aglit-smoke-test-on-demand',
    'aglit-computer-setup-on-demand',
    'aglit-account-login-on-demand',
    'aglit-integrations-sanity-on-demand',
  ]);

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} should be on-demand.`);
    assert(
      taskTemplate.task.trigger.length === 0,
      `Task ${taskTemplate.id} should have no trigger.`
    );

    const config = taskTemplate.task.sequence.tool.config;
    const args = config.arguments as Record<string, unknown>;
    const taskExecutionMetadata = (
      config.metadata as
        | { taskExecution?: { openWindowedChat?: boolean; autoApproveTools?: boolean } }
        | undefined
    )?.taskExecution;
    const message = String(args?.message || '');

    assert(config.toolId === 'p1_chat', `Task ${taskTemplate.id} should launch chat.`);
    assert(config.agentId === 'root-agent', `Task ${taskTemplate.id} should run as root-agent.`);
    assert(args?.agent_id === undefined, `Task ${taskTemplate.id} must not use args.agent_id.`);
    assert(
      args?.completion_mode === 'queued',
      `Task ${taskTemplate.id} should use durable queued chat ownership.`
    );
    assert(
      args?.focus === false,
      `Task ${taskTemplate.id} must keep the launched chat backgrounded.`
    );
    assert(
      taskExecutionMetadata?.openWindowedChat === false,
      `Task ${taskTemplate.id} must not open a windowed chat.`
    );
    assert(
      taskExecutionMetadata?.autoApproveTools === false,
      `Task ${taskTemplate.id} should keep auto-approve disabled.`
    );

    if (taskTemplate.id === 'aglit-smoke-test-on-demand') {
      assert(/desktop/i.test(message), 'Smoke task should mention desktop tools.');
      assert(/browser/i.test(message), 'Smoke task should mention browser tools.');
      assert(/terminal/i.test(message), 'Smoke task should mention terminal tools.');
      assert(/pass\/fail table/i.test(message), 'Smoke task should request pass/fail output.');
    }
    if (taskTemplate.id === 'aglit-managed-device-canary-qa-on-demand') {
      assert(
        /__AGLIT_MANAGED_DEVICE_CANARY_PRD__/i.test(message),
        'PRD canary task should use the export placeholder.'
      );
    }
    if (taskTemplate.id === 'aglit-computer-setup-on-demand') {
      assert(
        /Chrome extension: Aglit AI/i.test(message),
        'Setup task should mention Aglit AI extension.'
      );
      assert(
        /Chrome extension: Codex/i.test(message),
        'Setup task should mention Codex extension.'
      );
      assert(
        /Chrome extension: Claude/i.test(message),
        'Setup task should mention Claude extension.'
      );
      assert(/Desktop app: Aglit AI/i.test(message), 'Setup task should mention Aglit AI app.');
      assert(/Desktop app: Codex App/i.test(message), 'Setup task should mention Codex app.');
      assert(/Desktop app: Claude App/i.test(message), 'Setup task should mention Claude app.');
      assert(
        /already installed/i.test(message),
        'Setup task should avoid reinstalling existing software.'
      );
    }
    if (taskTemplate.id === 'aglit-account-login-on-demand') {
      assert(
        /Use p1_passwords to retrieve configured credentials/i.test(message),
        'Login task should use p1_passwords as the credential boundary.'
      );
      assert(
        /Do not search the repository or package secret tree directly/i.test(message),
        'Login task should avoid direct package secret access.'
      );
      assert(
        /demo@example\.com/i.test(message),
        'Login task should mention allen@aglit.ai.'
      );
      assert(/Google/i.test(message), 'Login task should mention Google.');
      assert(/GitHub/i.test(message), 'Login task should mention GitHub.');
      assert(/Vercel/i.test(message), 'Login task should mention Vercel.');
      assert(
        /Do not print, log, copy, or summarize raw passwords/i.test(message),
        'Login task should protect secrets.'
      );
    }
    if (taskTemplate.id === 'aglit-integrations-sanity-on-demand') {
      assert(
        /Computer Setup task/i.test(message),
        'Integrations task should require Computer Setup first.'
      );
      assert(
        /Account Login task/i.test(message),
        'Integrations task should require Account Login first.'
      );
      assert(/GitHub/i.test(message), 'Integrations task should mention GitHub.');
      assert(/PR/i.test(message), 'Integrations task should require a PR.');
      assert(/Vercel/i.test(message), 'Integrations task should mention Vercel.');
      assert(/Google Doc/i.test(message), 'Integrations task should mention Google Docs.');
      assert(/Gmail/i.test(message), 'Integrations task should mention Gmail.');
      assert(
        /Primary assistant email/i.test(message),
        'Integrations task should mention primary assistant email.'
      );
      assert(
        /Merdy/i.test(message),
        'Integrations task should mention Merdy assistant email coverage.'
      );
      assert(
        /Handy/i.test(message),
        'Integrations task should mention Handy assistant email coverage.'
      );
      assert(
        /Scally/i.test(message),
        'Integrations task should mention Scally assistant email coverage.'
      );
      assert(
        /Cappy/i.test(message),
        'Integrations task should mention Cappy assistant email coverage.'
      );
      assert(
        /Opy/i.test(message),
        'Integrations task should mention Opy assistant email coverage.'
      );
      assert(
        /Xari/i.test(message),
        'Integrations task should mention Xari assistant email coverage.'
      );
      assert(
        /response email arrives/i.test(message),
        'Integrations task should require assistant email responses.'
      );
      assert(
        /CUA\/browser Gmail/i.test(message),
        'Integrations task should allow visible Gmail CUA fallback.'
      );
      assert(
        /allen@aglit\.ai/i.test(message),
        'Integrations task should name the visible Gmail sender fallback.'
      );
      assert(
        /sent-state proof/i.test(message),
        'Integrations task should require visible sent-state proof for Gmail CUA fallback.'
      );
      assert(/Google Sheet/i.test(message), 'Integrations task should mention Google Sheets.');
      assert(
        /attachment|image/i.test(message),
        'Integrations task should require rich attachments/images.'
      );
      assert(
        /inline screenshot/i.test(message),
        'Integrations task should require inline screenshots.'
      );
      assert(
        /opened Google Doc/i.test(message),
        'Integrations task should require opened Google Doc screenshot proof.'
      );
      assert(
        /sent email/i.test(message),
        'Integrations task should require sent Gmail screenshot proof.'
      );
      assert(
        /primary assistant email response/i.test(message),
        'Integrations task should require assistant email screenshot proof.'
      );
      assert(
        /approval card/i.test(message),
        'Integrations task should require approval-card proof.'
      );
      assert(
        /opened spreadsheet/i.test(message),
        'Integrations task should require opened spreadsheet screenshot proof.'
      );
      assert(
        /aglit-canary-\{\{workflow.runId\}\}/i.test(message),
        'Integrations task should define the canary marker.'
      );
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: manifest.slug,
        tasks: resources.tasks.map(task => task.id),
      },
      null,
      2
    )
  );
}

run();
