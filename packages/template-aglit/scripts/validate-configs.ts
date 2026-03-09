import assert from 'node:assert/strict';
import { PACKAGE_MANIFEST } from '../dist/src/manifest.js';
import { TEMPLATE_PROFILE_IDS } from '../dist/src/profiles/index.js';

function run(): void {
  const manifest = PACKAGE_MANIFEST;
  const { resources } = manifest;

  assert(
    resources.agents.length === 2,
    'Template should include exactly 2 isolated high-risk agents.'
  );
  assert(
    resources.tasks.length === 4,
    'Template should include exactly 4 default root-agent tasks.'
  );
  assert(resources.browserProfiles.length > 0, 'At least one browser profile is required.');
  assert(resources.containerProfiles.length > 0, 'At least one container profile is required.');
  assert(resources.desktopAppProfiles.length > 0, 'At least one desktop app profile is required.');

  const browserIds = new Set(resources.browserProfiles.map(profile => profile.id));
  const terminalIds = new Set(resources.containerProfiles.map(profile => profile.id));
  const desktopIds = new Set(resources.desktopAppProfiles.map(profile => profile.id));

  const cloudflareAgent = resources.agents.find(
    agent => agent.id === 'template-cloudflare-security-agent'
  );
  const redditAgent = resources.agents.find(
    agent => agent.id === 'template-reddit-moderation-agent'
  );
  assert(cloudflareAgent, 'Template Cloudflare security agent is required.');
  assert(redditAgent, 'Template Reddit moderation agent is required.');
  assert(
    manifest.primaryAssistantAgentId === 'template-cloudflare-security-agent',
    'Template manifest should define the Cloudflare agent as primaryAssistantAgentId.'
  );
  assert(
    manifest.primaryAssistantName === 'Ethan',
    'Template manifest should define Ethan as the primary assistant.'
  );
  assert(
    cloudflareAgent.name === 'Ethan',
    'Template Cloudflare agent should use human name Ethan.'
  );
  assert(redditAgent.name === 'Maya', 'Template Reddit agent should use human name Maya.');
  assert(
    cloudflareAgent.providerSettings?.avatarModel === 'avatar-sample-c',
    'Template Cloudflare agent should use a default VRM avatar.'
  );
  assert(
    redditAgent.providerSettings?.avatarModel === 'avatar-sample-a',
    'Template Reddit agent should use a default VRM avatar.'
  );
  assert(
    cloudflareAgent.securityConfig?.browserProfileId === TEMPLATE_PROFILE_IDS.cloudflareBrowser,
    'Template Cloudflare agent should use cloudflare browser profile.'
  );
  assert(
    redditAgent.securityConfig?.browserProfileId === TEMPLATE_PROFILE_IDS.redditBrowser,
    'Template Reddit agent should use reddit browser profile.'
  );

  for (const agent of resources.agents) {
    const security = agent.securityConfig;
    assert(security?.browserProfileId, `Agent ${agent.id} missing browserProfileId.`);
    assert(security?.terminalProfileId, `Agent ${agent.id} missing terminalProfileId.`);
    assert(security?.desktopAppProfileId, `Agent ${agent.id} missing desktopAppProfileId.`);

    assert(
      browserIds.has(security.browserProfileId),
      `Agent ${agent.id} references unknown browser profile ${security.browserProfileId}.`
    );
    assert(
      terminalIds.has(security.terminalProfileId),
      `Agent ${agent.id} references unknown terminal profile ${security.terminalProfileId}.`
    );
    assert(
      desktopIds.has(security.desktopAppProfileId),
      `Agent ${agent.id} references unknown desktop profile ${security.desktopAppProfileId}.`
    );
  }

  const expectedTaskIds = new Set([
    'template-designer-on-demand',
    'template-release-canary-on-demand',
    'template-marketing-video-on-demand',
    'template-website-launch-on-demand',
  ]);

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected template task id ${taskTemplate.id}.`);
    assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} must be on_demand.`);
    assert(
      Array.isArray(taskTemplate.task.trigger),
      `Task ${taskTemplate.id} trigger must be an array.`
    );
    assert(
      taskTemplate.task.trigger.length === 0,
      `On-demand task ${taskTemplate.id} should use an empty trigger array.`
    );

    const toolNode = taskTemplate.task.sequence?.tool;
    assert(toolNode?.type === 'call-tool', `Task ${taskTemplate.id} must use call-tool.`);
    assert(
      toolNode?.config?.toolId === 'p1_chat',
      `Task ${taskTemplate.id} must use p1_chat for create-chat workflow.`
    );

    const args = toolNode?.config?.arguments as Record<string, unknown> | undefined;
    assert(args?.action === 'send_message', `Task ${taskTemplate.id} action must be send_message.`);
    assert(args?.agent_id === 'root-agent', `Task ${taskTemplate.id} should target root-agent.`);
    assert(
      typeof args?.message === 'string' && args.message.length > 0,
      `Task ${taskTemplate.id} missing message.`
    );

    if (taskTemplate.id === 'template-website-launch-on-demand') {
      assert(
        typeof args?.message === 'string' && args.message.includes('{{parameters.topic}}'),
        'Website launch task should parameterize the requested website topic.'
      );
      assert(
        typeof args?.message === 'string' &&
          args.message.includes('Gmail') &&
          args.message.includes('Vercel'),
        'Website launch task should include Gmail and Vercel execution guidance.'
      );
      assert(
        args?.enable_autopilot === true,
        'Website launch task should run with autopilot enabled.'
      );
      assert(
        args?.await_final_message === true,
        'Website launch task should await a final message.'
      );
      assert(args?.focus === true, 'Website launch task should open a focused session.');
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: manifest.slug,
        counts: {
          agents: resources.agents.length,
          tasks: resources.tasks.length,
          browserProfiles: resources.browserProfiles.length,
          containerProfiles: resources.containerProfiles.length,
          desktopAppProfiles: resources.desktopAppProfiles.length,
          customTools: resources.customTools.length,
        },
      },
      null,
      2
    )
  );
}

run();
