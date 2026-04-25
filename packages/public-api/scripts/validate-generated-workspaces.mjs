import generatedEnterpriseWorkspaces from '../src/worker/generated-enterprise-workspaces.json' with { type: 'json' };

const fail = message => {
  throw new Error(message);
};

const workspaces = Array.isArray(generatedEnterpriseWorkspaces.workspaces)
  ? generatedEnterpriseWorkspaces.workspaces
  : [];

const aglitWorkspace = workspaces.find(entry =>
  Array.isArray(entry.vanitySubdomains) && entry.vanitySubdomains.includes('aglit')
);

if (!aglitWorkspace) {
  fail('Missing generated vanity workspace entry for aglit.');
}

if (aglitWorkspace.primaryAssistantName !== 'Lucas') {
  fail(`Aglit workspace primaryAssistantName must be Lucas, got ${JSON.stringify(aglitWorkspace.primaryAssistantName)}.`);
}

if (aglitWorkspace.primaryAssistantAgentId !== 'aglit-lucas-agent') {
  fail(
    `Aglit workspace primaryAssistantAgentId must be aglit-lucas-agent, got ${JSON.stringify(aglitWorkspace.primaryAssistantAgentId)}.`
  );
}

const bootstrapResources = aglitWorkspace.bootstrapResources;
if (!bootstrapResources || typeof bootstrapResources !== 'object') {
  fail('Aglit workspace must include bootstrapResources.');
}

const taskEntries = Array.isArray(bootstrapResources.tasks) ? bootstrapResources.tasks : [];
if (taskEntries.length === 0) {
  fail('Aglit workspace must expose bootstrap task resources.');
}

const agentEntries = Array.isArray(bootstrapResources.agents) ? bootstrapResources.agents : [];
if (!agentEntries.some(entry => entry && entry.name === 'Lucas')) {
  fail('Aglit workspace bootstrap agents must include Lucas.');
}

console.log('[validate-generated-workspaces] PASS: aglit workspace bootstrap includes Lucas and task resources');
