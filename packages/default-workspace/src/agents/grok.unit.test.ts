import test from 'node:test';
import assert from 'node:assert/strict';

import { GROK_AGENT, GROK_AGENT_ID } from './grok';
import { DEFAULT_WORKSPACE_PACKAGE } from '../manifest';

test('Grok is a visible default-workspace computer-use agent', () => {
  assert.equal(GROK_AGENT.id, GROK_AGENT_ID);
  assert.equal(GROK_AGENT.name, 'Grok');
  assert.equal(GROK_AGENT.hidden, false);
  assert.equal(GROK_AGENT.baseAgentId, 'root-agent');
  assert.equal(GROK_AGENT.providerSettings?.chatProvider, 'grok');
  assert.equal(GROK_AGENT.providerSettings?.chatModel, 'grok-4.6');

  const toolIds = new Set<string>((GROK_AGENT.toolIds ?? []) as string[]);
  for (const toolId of ['p1_browser', 'p1_desktop', 'p1_task']) {
    assert.ok(toolIds.has(toolId), `Missing computer-use tool: ${toolId}`);
  }

  const manifestAgents = DEFAULT_WORKSPACE_PACKAGE.resources.agents ?? [];
  assert.ok(
    manifestAgents.some(agent => agent.id === GROK_AGENT.id),
    'Grok must be included in default workspace manifest agents'
  );
});
