import generatedEnterpriseWorkspaces from '../src/worker/generated-enterprise-workspaces.json' with { type: 'json' };
import managedDeviceRegistry from '../src/worker/managed-device-registry.json' with { type: 'json' };

const fail = message => {
  throw new Error(message);
};

const workspaces = Array.isArray(generatedEnterpriseWorkspaces.workspaces)
  ? generatedEnterpriseWorkspaces.workspaces
  : [];

const primaryAssistantNames = new Map();
for (const workspace of workspaces) {
  const primaryAssistantName =
    typeof workspace?.primaryAssistantName === 'string'
      ? workspace.primaryAssistantName.trim()
      : '';
  if (!primaryAssistantName) {
    continue;
  }
  const normalizedName = primaryAssistantName.toLocaleLowerCase();
  const existingWorkspace = primaryAssistantNames.get(normalizedName);
  if (existingWorkspace) {
    fail(
      `Workspace primary assistant names must be unique: "${primaryAssistantName}" is used by both ${existingWorkspace} and ${workspace.workspaceKey ?? workspace.workspaceId ?? 'unknown workspace'}.`
    );
  }
  primaryAssistantNames.set(
    normalizedName,
    workspace.workspaceKey ?? workspace.workspaceId ?? 'unknown workspace'
  );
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

  if (!device.remoteAccessAllowedEmailPatterns?.includes('allen@aglit.ai')) {
    fail(`${deviceName} must retain the fleet email allowlist.`);
  }
  if (!Array.isArray(device.workspaces) || device.workspaces.length !== 1) {
    fail(`${deviceName} must have exactly one static workspace reference.`);
  }
  const workspace = device.workspaces[0];
  if (!workspace.remoteAccessAllowedEmailPatterns?.includes('allen@aglit.ai')) {
    fail(`${deviceName} workspace must retain the fleet email allowlist.`);
  }
  if (
    typeof workspace.primaryAssistantName === 'string' &&
    workspace.primaryAssistantName.trim().toLocaleLowerCase() !== normalizedDeviceName
  ) {
    fail(`${deviceName} agent name must match its device name.`);
  }
}

const millyDevice = managedDeviceRegistry.find(device => device?.deviceName === 'Milly');
if (millyDevice?.emailTaskTriggers?.enabled !== true) {
  fail('Milly must retain default email-task triggers.');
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

if (aglitWorkspace.primaryAssistantName !== 'Agle') {
  fail(
    `Aglit workspace primaryAssistantName must be Agle, got ${JSON.stringify(aglitWorkspace.primaryAssistantName)}.`
  );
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
if (taskEntries.length !== 0) {
  fail('Aglit workspace must not expose legacy bootstrap task resources.');
}

const agentEntries = Array.isArray(bootstrapResources.agents) ? bootstrapResources.agents : [];
if (agentEntries.length !== 1 || agentEntries[0]?.name !== 'Agle') {
  fail('Aglit workspace bootstrap agents must contain only the stable Agle base agent.');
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
  fail(`Miki workspace allowed emails mismatch, got ${JSON.stringify(actualMikiEmailPatterns)}.`);
}

const mikiTasks = Array.isArray(mikiWorkspace.bootstrapResources?.tasks)
  ? mikiWorkspace.bootstrapResources.tasks
  : [];
if (!mikiTasks.some(entry => entry?.id === 'miki-account-bootstrap-smoke')) {
  fail('Miki workspace bootstrap tasks must include the account setup smoke task.');
}

console.log(
  '[validate-generated-workspaces] PASS: agent names are unique and aglit/miki workspaces expose expected bootstrap resources'
);
