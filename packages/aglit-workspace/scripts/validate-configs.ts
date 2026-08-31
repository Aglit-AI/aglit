import assert from 'node:assert/strict';
import { AGLIT_AGLIT_PACKAGE, AGLIT_BASE_SYSTEM_PROMPT } from '../src/index.ts';

function run(): void {
  const { resources } = AGLIT_AGLIT_PACKAGE;
  const [agent] = resources.agents;

  assert.equal(
    AGLIT_AGLIT_PACKAGE.workspaceId,
    '5c380cb04542b8c3a1d56ae108cd7c7d',
    'Aglit workspace must retain its stable routing ID.'
  );
  assert.equal(
    'runtime' in AGLIT_AGLIT_PACKAGE,
    false,
    'Aglit workspace must not orchestrate streams.'
  );
  assert.equal(resources.agents.length, 1, 'Aglit workspace must expose one shared base agent.');
  assert.equal(agent?.id, 'aglit-agle-agent', 'Aglit base agent must retain its stable ID.');
  assert.equal(agent?.extendedSystemPrompt, AGLIT_BASE_SYSTEM_PROMPT);
  assert.equal(resources.tasks.length, 0);
  assert.equal(resources.customTools.length, 0);
  assert.equal(resources.widgets?.length, 0);
  assert.equal(resources.browserProfiles.length, 0);
  assert.equal(resources.containerProfiles.length, 0);
  assert.equal(resources.desktopAppProfiles.length, 0);

  console.log('Aglit workspace static agent config is valid.');
}

run();
