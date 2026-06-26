import generatedEnterpriseWorkspaces from '../src/worker/generated-enterprise-workspaces.json' with { type: 'json' };

const fail = message => {
  throw new Error(message);
};

const workspaces = Array.isArray(generatedEnterpriseWorkspaces.workspaces)
  ? generatedEnterpriseWorkspaces.workspaces
  : [];

const aglitWorkspace = workspaces.find(
  entry =>
    entry?.workspaceKey === 'aglit-workspace' ||
    entry?.workspaceId === '5c380cb04542b8c3a1d56ae108cd7c7d'
);
const anthropicWorkspace = workspaces.find(entry =>
  Array.isArray(entry.vanitySubdomains) && entry.vanitySubdomains.includes('anthropic')
);
const mikiWorkspace = workspaces.find(entry =>
  Array.isArray(entry.vanitySubdomains) && entry.vanitySubdomains.includes('miki')
);

if (!aglitWorkspace) {
  fail('Missing generated workspace entry for aglit.');
}

if (aglitWorkspace.primaryAssistantName !== 'Agle') {
  fail(`Aglit workspace primaryAssistantName must be Agle, got ${JSON.stringify(aglitWorkspace.primaryAssistantName)}.`);
}

if (aglitWorkspace.primaryAssistantAgentId !== 'aglit-agle-agent') {
  fail(
    `Aglit workspace primaryAssistantAgentId must be aglit-agle-agent, got ${JSON.stringify(aglitWorkspace.primaryAssistantAgentId)}.`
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
if (!agentEntries.some(entry => entry && entry.name === 'Agle')) {
  fail('Aglit workspace bootstrap agents must include Agle.');
}
const unexpectedAglitAgentNames = ['Lucas', 'Dwight', 'Gilfoyle'].filter(name =>
  agentEntries.some(entry => entry && entry.name === name)
);
if (unexpectedAglitAgentNames.length > 0) {
  fail(
    `Aglit workspace bootstrap agents must only include Agle; found ${unexpectedAglitAgentNames.join(', ')}.`
  );
}

if (!anthropicWorkspace) {
  fail('Missing generated vanity workspace entry for anthropic.');
}

if (anthropicWorkspace.workspaceId !== 'ea79a2fd0f1c4f80b9af64189c3a7483') {
  fail(
    `Anthropic workspaceId must match managed registry, got ${JSON.stringify(anthropicWorkspace.workspaceId)}.`
  );
}

if (anthropicWorkspace.primaryAssistantName !== 'Anthy') {
  fail(
    `Anthropic workspace primaryAssistantName must be Anthy, got ${JSON.stringify(anthropicWorkspace.primaryAssistantName)}.`
  );
}

const anthropicTasks = Array.isArray(anthropicWorkspace.bootstrapResources?.tasks)
  ? anthropicWorkspace.bootstrapResources.tasks
  : [];
if (!anthropicTasks.some(entry => entry?.id === 'anthropic-anthropic-lucas-agent-email-trigger')) {
  fail('Anthropic workspace bootstrap tasks must include the Anthy email trigger.');
}

if (!mikiWorkspace) {
  fail('Missing generated vanity workspace entry for miki.');
}

if (mikiWorkspace.companyId !== 'miki.aglit.ai') {
  fail(`Miki workspace companyId must be miki.aglit.ai, got ${JSON.stringify(mikiWorkspace.companyId)}.`);
}

const expectedMikiEmailPatterns = [
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
  'allen@aglit.ai',
];
const actualMikiEmailPatterns = Array.isArray(mikiWorkspace.remoteAccessAllowedEmailPatterns)
  ? mikiWorkspace.remoteAccessAllowedEmailPatterns
  : [];
if (JSON.stringify(actualMikiEmailPatterns) !== JSON.stringify(expectedMikiEmailPatterns)) {
  fail(
    `Miki workspace allowed emails mismatch, got ${JSON.stringify(actualMikiEmailPatterns)}.`
  );
}

const mikiTasks = Array.isArray(mikiWorkspace.bootstrapResources?.tasks)
  ? mikiWorkspace.bootstrapResources.tasks
  : [];
if (!mikiTasks.some(entry => entry?.id === 'miki-account-bootstrap-smoke')) {
  fail('Miki workspace bootstrap tasks must include the account setup smoke task.');
}

console.log(
  '[validate-generated-workspaces] PASS: aglit, anthropic, and miki workspaces include expected bootstrap resources'
);
