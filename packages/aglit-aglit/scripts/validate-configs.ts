import assert from 'node:assert/strict';
import { AGLIT_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { AGLIT_PROFILE_IDS } from '../dist/src/profiles/index.js';
import { AGLIT_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';

function run(): void {
  const manifest = AGLIT_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 2, 'Expected exactly 2 isolated high-risk agents.');
  assert(resources.tasks.length === 5, 'Expected exactly 5 low-risk root-agent tasks.');

  const browserIds = new Set(resources.browserProfiles.map(profile => profile.id));
  const terminalIds = new Set(resources.containerProfiles.map(profile => profile.id));
  const desktopIds = new Set(resources.desktopAppProfiles.map(profile => profile.id));

  const cloudflareAgent = resources.agents.find(
    agent => agent.id === 'aglit-cloudflare-security-agent'
  );
  const redditAgent = resources.agents.find(agent => agent.id === 'aglit-reddit-moderation-agent');

  assert(cloudflareAgent, 'Cloudflare security agent is required.');
  assert(redditAgent, 'Reddit moderation agent is required.');
  assert(
    cloudflareAgent.name === 'Ethan',
    'Cloudflare security agent should use human name Ethan.'
  );
  assert(redditAgent.name === 'Maya', 'Reddit moderation agent should use human name Maya.');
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

  for (const agent of resources.agents) {
    const security = agent.securityConfig;
    assert(security?.browserProfileId, `Agent ${agent.id} missing browserProfileId.`);
    assert(security?.terminalProfileId, `Agent ${agent.id} missing terminalProfileId.`);
    assert(security?.desktopAppProfileId, `Agent ${agent.id} missing desktopAppProfileId.`);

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

  const requiredAllowlist = ['custom_web_reddit', 'custom_web_cloudflare', 'custom_web_linear'];
  for (const toolId of requiredAllowlist) {
    assert(
      AGLIT_CUSTOM_TOOL_ALLOWLIST.includes(toolId as (typeof AGLIT_CUSTOM_TOOL_ALLOWLIST)[number]),
      `${toolId} missing from custom tool allowlist.`
    );
  }

  const expectedRootTaskIds = new Set([
    'aglit-designer-on-demand',
    'aglit-release-canary-on-demand',
    'aglit-cloudflare-error-log-breakdown-on-demand',
    'aglit-key-metrics-24h-on-demand',
    'aglit-marketing-video-on-demand',
  ]);

  for (const taskTemplate of resources.tasks) {
    assert(expectedRootTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    const isHourlyDataTask =
      taskTemplate.id === 'aglit-cloudflare-error-log-breakdown-on-demand' ||
      taskTemplate.id === 'aglit-key-metrics-24h-on-demand';

    if (isHourlyDataTask) {
      assert(taskTemplate.runMode === 'scheduled', `Task ${taskTemplate.id} must be scheduled.`);
      assert(
        Array.isArray(taskTemplate.task.trigger) && taskTemplate.task.trigger.length === 1,
        `Task ${taskTemplate.id} should have exactly one hourly trigger.`
      );
      const trigger = taskTemplate.task.trigger[0] as Record<string, unknown>;
      assert(trigger.type === 'time', `Task ${taskTemplate.id} trigger must be time-based.`);
      assert(trigger.frequency === 'hourly', `Task ${taskTemplate.id} trigger must be hourly.`);
      assert(
        typeof trigger.startDate === 'string' && trigger.startDate.length > 0,
        `Task ${taskTemplate.id} must define startDate.`
      );
      assert(
        typeof trigger.timeOfDay === 'string' && trigger.timeOfDay.length > 0,
        `Task ${taskTemplate.id} must define timeOfDay.`
      );
      assert(
        typeof trigger.timezone === 'string' && trigger.timezone.length > 0,
        `Task ${taskTemplate.id} must define timezone.`
      );
    } else {
      assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} must be on_demand.`);
      assert(
        taskTemplate.task.trigger.length === 0,
        `Task ${taskTemplate.id} should have empty trigger for on-demand.`
      );
    }
    const args = taskTemplate.task.sequence.tool.config.arguments as Record<string, unknown>;
    const message = String(args?.message || '');
    assert(args?.agent_id === 'root-agent', `Task ${taskTemplate.id} should target root-agent.`);

    if (taskTemplate.id === 'aglit-designer-on-demand') {
      assert(/design/i.test(message), 'Designer task should mention design output.');
    }
    if (taskTemplate.id === 'aglit-release-canary-on-demand') {
      assert(/release/i.test(message), 'Release canary task should mention release command.');
      assert(/canary/i.test(message), 'Release canary task should mention canary app.');
      assert(/Gemini OAuth/i.test(message), 'Release canary task should mention Gemini OAuth.');
      assert(/hello/i.test(message), 'Release canary task should mention hello message.');
    }
    if (taskTemplate.id === 'aglit-marketing-video-on-demand') {
      assert(/marketing/i.test(message), 'Marketing video task should mention marketing.');
      assert(/video/i.test(message), 'Marketing video task should mention video output.');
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
