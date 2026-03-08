import assert from 'node:assert/strict';
import { HANDSHAKE_LUCAS_AGENT_ID } from '../dist/src/agents/index.js';
import { HANDSHAKE_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { HANDSHAKE_CUSTOM_TOOL_ALLOWLIST } from '../dist/src/tools/index.js';

function run(): void {
  const manifest = HANDSHAKE_AGLIT_PACKAGE;
  const { resources } = manifest;

  assert(resources.agents.length === 1, 'Expected exactly 1 managed agent.');
  assert(resources.tasks.length === 4, 'Expected exactly 4 managed on-demand tasks.');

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
  assert(/OpenAPI/i.test(lucasAgent.systemPrompt ?? ''), 'Lucas prompt should require OpenAPI.');
  assert(/Vercel/i.test(lucasAgent.systemPrompt ?? ''), 'Lucas prompt should mention Vercel.');
  assert(
    /restore/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should mention restoreable state.'
  );
  assert(
    /Google Docs/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should mention Google Docs.'
  );
  assert(
    /Office tool|Office/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should prefer the Office tool for PRD formatting.'
  );
  assert(
    /paste the full document text at once|paste the full PRD text in one operation/i.test(
      lucasAgent.systemPrompt ?? ''
    ),
    'Lucas prompt should allow full-document paste fallback.'
  );
  assert(
    /local launch|launch locally/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should mention local launch.'
  );
  assert(
    /~\/\.aglit-ai/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should mention the default greenfield project path.'
  );
  assert(
    /GitHub/i.test(lucasAgent.systemPrompt ?? ''),
    'Lucas prompt should mention GitHub setup for greenfield projects.'
  );
  assert(
    HANDSHAKE_CUSTOM_TOOL_ALLOWLIST.includes('custom_web_linear'),
    'custom_web_linear should be allowlisted.'
  );

  const expectedTaskIds = new Set([
    'handshake-rl-environment-prd-on-demand',
    'handshake-linear-rl-delivery-plan-on-demand',
    'handshake-implement-linear-ticket-on-demand',
    'handshake-launch-rl-environment-locally-on-demand',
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
    const taskName = String(taskTemplate.task.name || '');
    assert(/^[A-Z][a-z]+ /.test(taskName), `Task ${taskTemplate.id} should start with a verb.`);

    assert(
      args?.agent_id === HANDSHAKE_LUCAS_AGENT_ID,
      `Task ${taskTemplate.id} should target ${HANDSHAKE_LUCAS_AGENT_ID}.`
    );

    if (taskTemplate.id === 'handshake-rl-environment-prd-on-demand') {
      assert(taskName === 'Create RL Environment PRD', 'PRD task should use the verb-first title.');
      assert(/website|browser/i.test(message), 'PRD task should require website exploration.');
      assert(/reward/i.test(message), 'PRD task should mention reward design.');
      assert(/Linear/i.test(message), 'PRD task should recommend Linear follow-up.');
      assert(/OpenAPI/i.test(message), 'PRD task should mention OpenAPI.');
      assert(/Vercel/i.test(message), 'PRD task should mention Vercel.');
      assert(
        /restore|state transition/i.test(message),
        'PRD task should mention restoreable state.'
      );
      assert(/Google Docs/i.test(message), 'PRD task should mention Google Docs.');
      assert(/Office tool|Office/i.test(message), 'PRD task should prefer the Office tool.');
      assert(
        /paste the full PRD text in one operation|paste the full document text at once/i.test(
          message
        ),
        'PRD task should allow full-document paste fallback.'
      );
      assert(
        /local launch|launch the environment locally/i.test(message),
        'PRD task should mention local launch.'
      );
      assert(
        /~\/\.aglit-ai/i.test(message),
        'PRD task should mention the default greenfield project path.'
      );
    }

    if (taskTemplate.id === 'handshake-linear-rl-delivery-plan-on-demand') {
      assert(
        taskName === 'Create RL Delivery Plan in Linear',
        'Linear task should use the verb-first title.'
      );
      assert(/Linear/i.test(message), 'Linear plan task should mention Linear.');
      assert(
        /acceptance criteria/i.test(message),
        'Linear plan task should mention acceptance criteria.'
      );
      assert(/proof/i.test(message), 'Linear plan task should mention proof artifacts.');
      assert(/OpenAPI/i.test(message), 'Linear plan task should mention OpenAPI.');
      assert(/Vercel/i.test(message), 'Linear plan task should mention Vercel.');
      assert(
        /local launch|launch the environment locally/i.test(message),
        'Linear plan task should mention local launch.'
      );
      assert(
        /~\/\.aglit-ai/i.test(message),
        'Linear plan task should mention the default greenfield project path.'
      );
      assert(/GitHub/i.test(message), 'Linear plan task should mention GitHub setup.');
    }

    if (taskTemplate.id === 'handshake-implement-linear-ticket-on-demand') {
      assert(
        taskName === 'Implement RL Environment',
        'Implementation task should use the verb-first title.'
      );
      assert(/worktree/i.test(message), 'Implementation task should require a worktree.');
      assert(/proof/i.test(message), 'Implementation task should require proof.');
      assert(/test|validation/i.test(message), 'Implementation task should mention validation.');
      assert(/OpenAPI/i.test(message), 'Implementation task should mention OpenAPI.');
      assert(/Vercel/i.test(message), 'Implementation task should mention Vercel.');
      assert(/database/i.test(message), 'Implementation task should mention real databases.');
      assert(
        /local launch|launch the environment locally/i.test(message),
        'Implementation task should mention local launch.'
      );
      assert(
        /~\/\.aglit-ai/i.test(message),
        'Implementation task should mention the default greenfield project path.'
      );
      assert(/GitHub/i.test(message), 'Implementation task should mention GitHub setup.');
    }

    if (taskTemplate.id === 'handshake-launch-rl-environment-locally-on-demand') {
      assert(
        taskName === 'Launch RL Environment Locally',
        'Local launch task should use the verb-first title.'
      );
      assert(/local/i.test(message), 'Local launch task should mention local execution.');
      assert(/proof|logs|verify/i.test(message), 'Local launch task should require proof.');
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
