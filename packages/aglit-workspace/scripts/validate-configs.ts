import assert from 'node:assert/strict';
import { AGLIT_AGLIT_PACKAGE } from '../src/index.ts';
import {
  AGLIT_ENGINEER_SYSTEM_PROMPT,
  MANAGER_RELIABILITY_GUIDANCE,
  SQUAD_ACCOUNT_GUIDANCE,
} from '../src/agents/aglit-agle-agent.ts';
import { DEMO_ACCOUNT_GUIDANCE } from '../src/agents/demo-team-content.ts';

function run(): void {
  const { resources } = AGLIT_AGLIT_PACKAGE;
  const [agent] = resources.agents;

  assert.equal(
    AGLIT_AGLIT_PACKAGE.workspaceId,
    '5c380cb04542b8c3a1d56ae108cd7c7d',
    'Aglit workspace must retain its stable routing ID.'
  );
  assert.deepEqual(
    Object.keys(AGLIT_AGLIT_PACKAGE.runtime ?? {}),
    ['models'],
    'Aglit workspace runtime may configure models but must not orchestrate streams.'
  );
  assert.equal(AGLIT_AGLIT_PACKAGE.runtime?.models?.defaults?.model, 'gpt-6-sol');
  assert.equal(AGLIT_AGLIT_PACKAGE.runtime?.models?.roleDefaults?.ic?.reasoningEffort, 'medium');
  assert.equal(AGLIT_AGLIT_PACKAGE.runtime?.models?.roleDefaults?.manager?.reasoningEffort, 'high');
  const employees = resources.agents.filter(
    candidate => !['aglit-mike-agent', 'aglit-milly-agent'].includes(candidate.id)
  );
  for (const name of ['Agle', 'Brian', 'Eglit', 'Miki']) {
    assert.ok(
      employees.some(employee => employee.name === name),
      `${name} must be available.`
    );
  }
  assert.equal(
    new Set(resources.agents.map(candidate => candidate.id)).size,
    resources.agents.length
  );
  for (const employee of employees) {
    assert.ok(employee.shortDescription?.trim(), `${employee.name} needs its role description.`);
    assert.ok(employee.description?.trim(), `${employee.name} needs its outcome and access scope.`);
    assert.ok(
      employee.extendedSystemPrompt?.startsWith(AGLIT_ENGINEER_SYSTEM_PROMPT),
      `${employee.name} must retain shared engineering and deployment restrictions.`
    );
  }
  assert.equal(agent?.id, 'aglit-mike-agent', 'Mike must be the manager.');
  assert.equal(AGLIT_AGLIT_PACKAGE.primaryAssistantAgentId, agent.id);
  assert.equal(
    resources.agents.find(candidate => candidate.id === 'aglit-agle-agent')?.version,
    40,
    'Agle must adopt the updated Squad deployment and teammate guidance.'
  );
  const assignments = resources.deviceAssignments ?? [];
  const manager = assignments.find(entry => entry.agentId === agent.id)!;
  assert.equal(manager.managerEmployeeId, undefined);
  for (const name of ['agle', 'miki', 'eglit']) {
    assert.equal(
      assignments.find(entry => entry.agentId === `aglit-${name}-agent`)?.managerEmployeeId,
      manager.employeeId
    );
  }
  for (const name of ['brian']) {
    assert.equal(
      assignments.find(entry => entry.agentId === `aglit-${name}-agent`)?.managerEmployeeId,
      'employee-6ff440cb793a8849'
    );
  }
  assert.ok(!assignments.some(entry => entry.agentId === 'aglit-lucas-agent'));
  assert.equal(resources.employeeTeams?.length, 2);
  assert.equal(
    resources.employeeTeams?.find(team => team.id === 'demo-team')?.name,
    'Support & Demo Squad'
  );
  const squadAgentIds = [
    'aglit-mike-agent',
    'aglit-agle-agent',
    'aglit-eglit-agent',
    'aglit-miki-agent',
  ];
  const demoAgentIds = ['aglit-milly-agent', 'aglit-brian-agent'];
  for (const agentId of squadAgentIds) {
    const squadAgent = resources.agents.find(candidate => candidate.id === agentId);
    const prompt = squadAgent?.extendedSystemPrompt ?? '';
    assert.ok(
      prompt.includes(SQUAD_ACCOUNT_GUIDANCE),
      `${agentId} must use the Squad development account.`
    );
    assert.ok(
      !prompt.includes(DEMO_ACCOUNT_GUIDANCE),
      `${agentId} must not receive Demo account credentials guidance.`
    );
    assert.ok(squadAgent?.toolIds?.includes('p1_passwords'), `${agentId} must access credentials.`);
  }
  for (const agentId of demoAgentIds) {
    const demoAgent = resources.agents.find(candidate => candidate.id === agentId);
    const prompt = demoAgent?.extendedSystemPrompt ?? '';
    assert.ok(
      prompt.includes(DEMO_ACCOUNT_GUIDANCE),
      `${agentId} must use the Demo Google account.`
    );
    assert.ok(
      !prompt.includes(SQUAD_ACCOUNT_GUIDANCE),
      `${agentId} must not receive Squad development-account guidance.`
    );
    assert.ok(
      !demoAgent?.toolIds?.includes('p1_passwords'),
      `${agentId} must not access passwords.`
    );
  }
  for (const managerId of ['aglit-mike-agent', 'aglit-milly-agent']) {
    assert.ok(
      resources.agents
        .find(candidate => candidate.id === managerId)
        ?.extendedSystemPrompt?.includes(MANAGER_RELIABILITY_GUIDANCE),
      `${managerId} must retain shared continuity, recovery, and delivery standards.`
    );
  }
  assert.equal(resources.tasks.length, 0);
  assert.equal(resources.customTools.length, 0);
  assert.equal(resources.widgets?.length, 0);
  assert.equal(resources.browserProfiles.length, 0);
  assert.equal(resources.containerProfiles.length, 0);
  assert.equal(resources.desktopAppProfiles.length, 0);

  console.log('Aglit workspace static agent config is valid.');
}

run();
