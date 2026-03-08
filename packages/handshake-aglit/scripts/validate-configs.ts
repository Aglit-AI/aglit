import assert from 'node:assert/strict';
import { HANDSHAKE_LUCAS_AGENT_ID } from '../dist/src/agents/index.js';
import { HANDSHAKE_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { HANDSHAKE_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';

function run(): void {
  const manifest = HANDSHAKE_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 1, 'Expected exactly 1 managed agent.');
  assert(resources.tasks.length === 3, 'Expected exactly 3 managed on-demand tasks.');

  const lucasAgent = resources.agents.find(agent => agent.id === HANDSHAKE_LUCAS_AGENT_ID);
  assert(lucasAgent, 'Joinhandshake Lucas agent is required.');
  assert(
    lucasAgent.name === 'Lucas (Joinhandshake)',
    'Joinhandshake Lucas agent should use branded name Lucas (Joinhandshake).'
  );
  assert(
    manifest.primaryAssistantAgentId === HANDSHAKE_LUCAS_AGENT_ID,
    'Manifest should define handshake-lucas-agent as the primary assistant.'
  );
  assert(
    /RL-environment|reinforcement-learning/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should focus on RL-environment work.'
  );
  assert(/Linear/i.test(lucasAgent.systemPrompt ?? ''), 'Lucas prompt should mention Linear.');
  assert(/worktree/i.test(lucasAgent.systemPrompt ?? ''), 'Lucas prompt should require worktrees.');
  assert(
    HANDSHAKE_CUSTOM_TOOL_ALLOWLIST.includes('custom_web_linear'),
    'custom_web_linear should be allowlisted.'
  );

  const expectedTaskIds = new Set([
    'handshake-rl-environment-prd-on-demand',
    'handshake-linear-rl-delivery-plan-on-demand',
    'handshake-implement-linear-ticket-on-demand',
  ]);

  for (const taskTemplate of resources.tasks) {
    assert(expectedTaskIds.has(taskTemplate.id), `Unexpected task found: ${taskTemplate.id}`);
    assert(taskTemplate.runMode === 'on_demand', `Task ${taskTemplate.id} must be on_demand.`);
    assert(
      taskTemplate.task.trigger.length === 0,
      `Task ${taskTemplate.id} should have empty trigger for on-demand.`
    );

    const args = taskTemplate.task.sequence.tool.config.arguments as Record<string, unknown>;
    const message = String(args?.message || '');

    assert(
      args?.agent_id === HANDSHAKE_LUCAS_AGENT_ID,
      `Task ${taskTemplate.id} should target ${HANDSHAKE_LUCAS_AGENT_ID}.`
    );

    if (taskTemplate.id === 'handshake-rl-environment-prd-on-demand') {
      assert(/website|browser/i.test(message), 'PRD task should require website exploration.');
      assert(/reward/i.test(message), 'PRD task should mention reward design.');
      assert(/Linear/i.test(message), 'PRD task should recommend Linear follow-up.');
    }

    if (taskTemplate.id === 'handshake-linear-rl-delivery-plan-on-demand') {
      assert(/Linear/i.test(message), 'Linear plan task should mention Linear.');
      assert(
        /acceptance criteria/i.test(message),
        'Linear plan task should mention acceptance criteria.'
      );
      assert(/proof/i.test(message), 'Linear plan task should mention proof artifacts.');
    }

    if (taskTemplate.id === 'handshake-implement-linear-ticket-on-demand') {
      assert(/worktree/i.test(message), 'Implementation task should require a worktree.');
      assert(/proof/i.test(message), 'Implementation task should require proof.');
      assert(/test|validation/i.test(message), 'Implementation task should mention validation.');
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
