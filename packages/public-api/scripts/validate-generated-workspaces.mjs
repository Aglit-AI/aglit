import aglitWorkspaceDefinition from '../../pipeline-app/workspaces/aglit/src/workspace.json' with { type: 'json' };
import generatedEnterpriseWorkspaces from '../../pipeline-app/data/generated-enterprise-workspaces.json' with { type: 'json' };
import managedDeviceRegistry from '../../pipeline-app/data/managed-device-registry.json' with { type: 'json' };

const fail = message => {
  throw new Error(message);
};

const workspaces = Array.isArray(generatedEnterpriseWorkspaces.workspaces)
  ? generatedEnterpriseWorkspaces.workspaces
  : [];

// Display names can repeat across workspaces (and inherit a device name).
// Workspace and agent identifiers, never names, define routing identity.
const workspaceIds = new Set();
for (const workspace of workspaces) {
  if (!workspace.workspaceId || workspaceIds.has(workspace.workspaceId)) {
    fail(`Missing or duplicate workspace identity: ${workspace.workspaceId}.`);
  }
  workspaceIds.add(workspace.workspaceId);
}

const managedDeviceNames = new Set();
for (const device of managedDeviceRegistry) {
  const deviceName = typeof device?.deviceName === 'string' ? device.deviceName.trim() : '';
  if (!deviceName) {
    fail('Every managed device must have a name.');
  }
  const normalizedDeviceName = deviceName.toLocaleLowerCase();
  if (managedDeviceNames.has(normalizedDeviceName)) {
    fail(`Managed device names must be unique: ${deviceName}.`);
  }
  managedDeviceNames.add(normalizedDeviceName);

  if ((device.remoteAccessAllowedEmailPatterns ?? []).length) fail('Managed device grants must use explicit team membership.');
  if (!Array.isArray(device.workspaces) || device.workspaces.length !== 1) {
    fail(`${deviceName} must have exactly one static workspace reference.`);
  }
  const workspace = device.workspaces[0];
  if ((workspace.remoteAccessAllowedEmailPatterns ?? []).length) fail('Managed workspace grants must use explicit team membership.');
  if (
    typeof workspace.primaryAssistantName === 'string' &&
    workspace.primaryAssistantName.trim().toLocaleLowerCase() !== normalizedDeviceName
  ) {
    fail(`${deviceName} agent name must match its device name.`);
  }
}

const millyDevice = managedDeviceRegistry.find(device => device?.deviceId === '6ff440cb793a8849');
if (millyDevice?.emailTaskTriggers?.enabled !== true) {
  fail('Milly must retain default email-task triggers.');
}
const irisDevice = managedDeviceRegistry.find(device => device?.deviceId === '7ff0961a4b103a28');
if (irisDevice?.workspaces?.[0]?.slug !== 'aglit-workspace') {
  fail('Iris must use Milly’s general-purpose Aglit Demo Team workspace.');
}
if (irisDevice?.workspaces?.[0]?.primaryAssistantAgentId !== 'aglit-iris-agent') {
  fail('Iris must retain her canonical Demo Team agent identity.');
}

const aglitWorkspace = workspaces.find(
  entry =>
    entry?.workspaceKey === 'aglit-workspace' ||
    entry?.workspaceId === '5c380cb04542b8c3a1d56ae108cd7c7d'
);
const mikiWorkspace = workspaces.find(
  entry => Array.isArray(entry.vanitySubdomains) && entry.vanitySubdomains.includes('miki')
);

if (!aglitWorkspace) {
  fail('Missing generated workspace entry for aglit.');
}

const managerName = aglitWorkspaceDefinition.teams.find(team => team.id === 'aglit-squad')?.manager;
const managerAgentId = aglitWorkspaceDefinition.employees[managerName]?.agentId;
if (!managerName || !managerAgentId) fail('Aglit Squad must have a configured manager.');
if (aglitWorkspace.primaryAssistantName !== managerName) {
  fail(
    `Aglit workspace primaryAssistantName must be ${managerName}, got ${JSON.stringify(aglitWorkspace.primaryAssistantName)}.`
  );
}

if (aglitWorkspace.primaryAssistantAgentId !== managerAgentId) {
  fail(
    `Aglit workspace primaryAssistantAgentId must be aglit-mike-agent, got ${JSON.stringify(aglitWorkspace.primaryAssistantAgentId)}.`
  );
}

const bootstrapResources = aglitWorkspace.bootstrapResources;
if (!bootstrapResources || typeof bootstrapResources !== 'object') {
  fail('Aglit workspace must include bootstrapResources.');
}

const taskEntries = Array.isArray(bootstrapResources.tasks) ? bootstrapResources.tasks : [];
const expectedDemoTaskIds = [
  'demo-team-audit-revenue-recognition-inputs',
  'demo-team-prepare-month-end-close-packet',
  'demo-team-reconcile-monthly-expenses',
  'demo-team-review-vendor-invoices',
  'demo-team-smoke-test-tax-certificate-portals',
  'demo-team-validate-state-tax-certificates',
];
if (!expectedDemoTaskIds.every(id => taskEntries.some(task => task?.id === id))) {
  fail('Aglit workspace must expose the optional Demo Team accounting task templates.');
}

const agentEntries = Array.isArray(bootstrapResources.agents) ? bootstrapResources.agents : [];
const agentIds = new Set(agentEntries.map(agent => agent.id));
if (
  agentIds.size !== agentEntries.length ||
  !Object.values(aglitWorkspaceDefinition.employees).every(employee => agentIds.has(employee.agentId))
) {
  fail('Aglit workspace bootstrap must contain its configured manager and employees with unique agent IDs.');
}

for (const resourceType of [
  'customTools',
  'widgets',
  'browserProfiles',
  'containerProfiles',
  'desktopAppProfiles',
]) {
  const entries = Array.isArray(bootstrapResources[resourceType])
    ? bootstrapResources[resourceType]
    : [];
  if (entries.length !== 0) {
    fail(`Aglit workspace must not expose legacy ${resourceType} resources.`);
  }
}

if (!mikiWorkspace) {
  fail('Missing generated vanity workspace entry for miki.');
}

if (mikiWorkspace.companyId !== 'miki.aglit.ai') {
  fail(
    `Miki workspace companyId must be miki.aglit.ai, got ${JSON.stringify(mikiWorkspace.companyId)}.`
  );
}

const expectedMikiEmailPatterns = [];
const actualMikiEmailPatterns = Array.isArray(mikiWorkspace.remoteAccessAllowedEmailPatterns)
  ? mikiWorkspace.remoteAccessAllowedEmailPatterns
  : [];
if (JSON.stringify(actualMikiEmailPatterns) !== JSON.stringify(expectedMikiEmailPatterns)) {
  fail('Miki workspace must not grant access through static email patterns.');
}

const mikiTasks = Array.isArray(mikiWorkspace.bootstrapResources?.tasks)
  ? mikiWorkspace.bootstrapResources.tasks
  : [];
if (!mikiTasks.some(entry => entry?.id === 'miki-account-bootstrap-smoke')) {
  fail('Miki workspace bootstrap tasks must include the account setup smoke task.');
}

console.log(
  '[validate-generated-workspaces] PASS: workspace identities and aglit/miki bootstrap resources are valid'
);
