import generatedEnterpriseWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';
import type {
  ManagedDeviceRegistryEntry,
  ManagedRegistryWorkspace,
} from './managed-device-registry-types';
import { getManagedDeviceAgentName } from './managed-device-registry-types';
import type { AgentEmailBox } from './remote-access-device-types';

const DEFAULT_EMPLOYEE_EMAIL_DOMAIN = 'aglit.ai';

const generatedWorkspaces = Array.isArray(
  (generatedEnterpriseWorkspaces as { workspaces?: unknown }).workspaces
)
  ? (generatedEnterpriseWorkspaces as { workspaces: Array<Record<string, unknown>> }).workspaces
  : [];

const generatedWorkspaceById = new Map(
  generatedWorkspaces
    .filter(workspace => typeof workspace.workspaceId === 'string')
    .map(workspace => [String(workspace.workspaceId).trim(), workspace])
);

const generatedWorkspaceBySlug = new Map(
  generatedWorkspaces
    .filter(workspace => typeof workspace.slug === 'string')
    .map(workspace => [String(workspace.slug).trim(), workspace])
);

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

const normalizeMailbox = (value: unknown): string | undefined => {
  const normalized = readTrimmedString(value)?.toLowerCase();
  return normalized || undefined;
};

const normalizeExplicitAgentEmailBoxes = (value: unknown): AgentEmailBox[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(entry => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const agentId = readTrimmedString(record.agentId);
      const actualEmail = normalizeMailbox(record.actualEmail);
      const emailAlias = normalizeMailbox(record.emailAlias);
      if (!agentId && !actualEmail && !emailAlias) {
        return null;
      }
      return {
        ...(agentId ? { agentId } : {}),
        ...(actualEmail ? { actualEmail } : {}),
        ...(emailAlias ? { emailAlias } : {}),
      } satisfies AgentEmailBox;
    })
    .filter((entry): entry is AgentEmailBox => entry !== null);
};

const resolveGeneratedWorkspace = (
  workspace: ManagedRegistryWorkspace
): Record<string, unknown> | undefined => {
  const workspaceId = readTrimmedString(workspace.workspaceId);
  if (workspaceId) {
    const byId = generatedWorkspaceById.get(workspaceId);
    if (byId) {
      return byId;
    }
  }
  const slug = readTrimmedString(workspace.slug);
  return slug ? generatedWorkspaceBySlug.get(slug) : undefined;
};

const resolveWorkspaceAssistantName = (
  device: ManagedDeviceRegistryEntry,
  workspace: ManagedRegistryWorkspace
): string | null => {
  const workspaceRecord = workspace as ManagedRegistryWorkspace & {
    primaryAssistantName?: unknown;
  };
  const generatedWorkspace = resolveGeneratedWorkspace(workspace);
  return (
    readTrimmedString(getManagedDeviceAgentName(device)) ||
    readTrimmedString(workspaceRecord.primaryAssistantName) ||
    readTrimmedString(generatedWorkspace?.primaryAssistantName)
  );
};

const resolveWorkspaceAgentId = (workspace: ManagedRegistryWorkspace): string | undefined => {
  const workspaceRecord = workspace as ManagedRegistryWorkspace & {
    primaryAssistantAgentId?: unknown;
  };
  const generatedWorkspace = resolveGeneratedWorkspace(workspace);
  return (
    readTrimmedString(workspaceRecord.primaryAssistantAgentId) ||
    readTrimmedString(generatedWorkspace?.primaryAssistantAgentId) ||
    undefined
  );
};

export const buildManagedDeviceAgentEmailBoxes = (
  device: ManagedDeviceRegistryEntry
): AgentEmailBox[] | undefined => {
  if (device.emailTaskTriggers?.enabled !== true) {
    return undefined;
  }

  const forwardingMailbox = normalizeMailbox(device.emailTaskTriggers.forwardingMailbox);

  const explicitBoxes = normalizeExplicitAgentEmailBoxes(
    (device as ManagedDeviceRegistryEntry & { agentEmailBoxes?: unknown }).agentEmailBoxes
  );
  const boxesByAlias = new Map<string, AgentEmailBox>();
  explicitBoxes.forEach(box => {
    const key = box.emailAlias || box.actualEmail || box.agentId;
    if (key) {
      boxesByAlias.set(key, box);
    }
  });

  for (const workspace of device.workspaces ?? []) {
    if (!forwardingMailbox) {
      continue;
    }
    const assistantName = resolveWorkspaceAssistantName(device, workspace);
    if (!assistantName) {
      continue;
    }
    const localPart = toEmailLocalPart(assistantName);
    if (!localPart) {
      continue;
    }
    const emailAlias = `${localPart}@${DEFAULT_EMPLOYEE_EMAIL_DOMAIN}`;
    if (boxesByAlias.has(emailAlias)) {
      continue;
    }
    boxesByAlias.set(emailAlias, {
      ...(resolveWorkspaceAgentId(workspace)
        ? { agentId: resolveWorkspaceAgentId(workspace) }
        : {}),
      actualEmail: forwardingMailbox,
      emailAlias,
    });
  }

  return boxesByAlias.size > 0 ? Array.from(boxesByAlias.values()) : undefined;
};
