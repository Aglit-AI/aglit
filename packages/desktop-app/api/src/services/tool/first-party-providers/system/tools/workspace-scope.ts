import { promises as fs } from 'fs';
import path from 'path';

import type { AgentConfig, Task } from '@aglit-ai/types';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';

import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { managedRuntimeCatalog } from '../../../../core/managed-runtime-data';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {
  getManagedWorkspaceDeviceAssignments,
  listPackageReferences,
  type PackageReferenceRecord,
} from '../../../../workspace/workspace-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';

/** Retired caller hints have no effect on server-resolved team configuration. */
export const omitRetiredWorkspaceSelectors = (
  args: Record<string, unknown>
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(args).filter(
      ([key]) =>
        ![
          'workspaceId',
          'workspace_id',
          'defaultWorkspaceId',
          'default_workspace_id',
          '_defaultWorkspaceId',
          'strict_workspace_scope',
        ].includes(key)
    )
  );

const trimToUndefined = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveDefaultWorkspaceIdFromReferences = (
  references: PackageReferenceRecord[]
): string | undefined => {
  const enabled = references.filter(reference => reference.enabled !== false);
  // Choosing the highest-scoring package could silently route a team operation
  // into another workspace. Setup must resolve ambiguity before tools can run.
  return enabled.length === 1 ? trimToUndefined(enabled[0].id) : undefined;
};

export type ResolvedWorkspaceScope = {
  workspaceId?: string;
  defaultWorkspaceId?: string;
  workspaceIdSource?: 'device' | 'default';
};

export type WorkspaceScopedArgs = {
  workspaceId?: string;
  _defaultWorkspaceId?: string;
};

export const resolveWorkspaceScope = async (
  storageManager: FileStorageManager,
  args: WorkspaceScopedArgs,
  context?: ToolExecutionContext
): Promise<ResolvedWorkspaceScope> => {
  // Configuration comes from the local runtime assignment, never session or caller hints.
  void args;
  void context;
  const deviceId = getLocalSessionDeviceId();
  const managedLaptop = normalizeRegisteredDeviceCatalog(managedRuntimeCatalog).devices.some(
    device => device.descriptor.deviceId === deviceId && device.descriptor.kind === 'laptop'
  );
  if (managedLaptop) {
    // Load after service initialization: the owner resolver also reads chat/task services.
    const { resolveKeyBoundEmployeeScope } = await import('../../../../devices/employee-device-scope');
    const scope = await resolveKeyBoundEmployeeScope(storageManager.getCapacityReadView(), deviceId);
    if (!scope || scope.deviceId !== deviceId || getLocalSessionDeviceId() !== deviceId)
      throw new Error('Assigned employee workspace is unavailable. Complete team setup before using tools.');
    return { workspaceId: scope.workspaceId, defaultWorkspaceId: scope.workspaceId, workspaceIdSource: 'device' };
  }
  const references = await listPackageReferences(storageManager);
  const matches: string[] = [];
  for (const reference of references.filter(reference => reference.enabled !== false)) {
    const assignments = await getManagedWorkspaceDeviceAssignments(storageManager, reference.id);
    if (assignments.some(assignment => assignment.primaryLaptopDeviceId === deviceId))
      matches.push(reference.id);
  }
  if (matches.length > 1) {
    throw new Error('Team workspace is ambiguous. Complete team setup before using tools.');
  }
  const deviceWorkspaceId = matches.length === 1 ? matches[0] : undefined;
  const defaultWorkspaceId = deviceWorkspaceId || resolveDefaultWorkspaceIdFromReferences(references);
  if (!deviceWorkspaceId && !defaultWorkspaceId && references.some(reference => reference.enabled !== false)) {
    throw new Error('Team workspace is ambiguous. Complete team setup before using tools.');
  }

  return {
    workspaceId: deviceWorkspaceId || defaultWorkspaceId,
    defaultWorkspaceId,
    workspaceIdSource: deviceWorkspaceId ? 'device' : defaultWorkspaceId ? 'default' : undefined,
  };
};

/** Configuration identity comes from the runtime assignment, never caller hints. */
export const getConfiguredTeamId = async (storageManager: FileStorageManager): Promise<string | undefined> =>
  (await resolveWorkspaceScope(storageManager, {})).workspaceId;

/** Internal configuration lookup; never accepts task, session or request selectors. */
export const requireConfiguredTeamId = async (storageManager: FileStorageManager): Promise<string> => {
  const scope = await resolveWorkspaceScope(storageManager, {});
  if (!scope.workspaceId) throw new Error('Employee team is not configured');
  return scope.workspaceId;
};

export const getAgentWorkspaceId = (
  agent: AgentConfig | null | undefined,
  fallbackWorkspaceId?: string
): string | undefined => {
  void agent;
  return fallbackWorkspaceId;
};

export const isTaskAccessibleForWorkspaceScope = (
  task: Task | null | undefined,
  scopedWorkspaceId?: string,
  defaultWorkspaceId?: string,
  options?: { strict?: boolean }
): boolean => {
  // The local authenticated device store belongs to its configured team. Retired
  // task metadata cannot select a team or grant access to another device store.
  if (!task) return false;
  const normalizedScopedWorkspaceId = trimToUndefined(scopedWorkspaceId);
  if (!normalizedScopedWorkspaceId) {
    return true;
  }

  void options;
  const normalizedDefaultWorkspaceId = trimToUndefined(defaultWorkspaceId);
  return Boolean(
    normalizedDefaultWorkspaceId && normalizedScopedWorkspaceId === normalizedDefaultWorkspaceId
  );
};

export const sanitizeWorkspaceToolSessionId = (
  workspaceId?: string,
  fallbackSessionId?: string
): string | undefined => {
  const normalizedWorkspace = trimToUndefined(workspaceId);
  if (normalizedWorkspace) {
    const sanitizedWorkspace = normalizedWorkspace
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (sanitizedWorkspace.length > 0) {
      return `workspace-${sanitizedWorkspace}`;
    }
  }
  return trimToUndefined(fallbackSessionId);
};

export const getCustomToolWorkspaceId = (
  toolRecord: Record<string, unknown> | null | undefined,
  fallbackWorkspaceId?: string
): string | undefined => {
  if (!toolRecord || typeof toolRecord !== 'object') {
    return fallbackWorkspaceId;
  }

  const topLevelWorkspaceId = trimToUndefined(toolRecord.workspaceId);
  if (topLevelWorkspaceId) {
    return topLevelWorkspaceId;
  }

  const toolEnvelope =
    toolRecord.tool && typeof toolRecord.tool === 'object' && !Array.isArray(toolRecord.tool)
      ? (toolRecord.tool as Record<string, unknown>)
      : null;
  if (toolEnvelope) {
    const toolWorkspaceId = trimToUndefined(toolEnvelope.workspaceId);
    if (toolWorkspaceId) {
      return toolWorkspaceId;
    }
  }

  const metadata =
    toolRecord.metadata &&
    typeof toolRecord.metadata === 'object' &&
    !Array.isArray(toolRecord.metadata)
      ? (toolRecord.metadata as Record<string, unknown>)
      : null;
  if (metadata) {
    const metadataWorkspaceId = trimToUndefined(metadata.workspaceId);
    if (metadataWorkspaceId) {
      return metadataWorkspaceId;
    }
  }

  return fallbackWorkspaceId;
};

export const isGitClonePath = async (candidatePath: string | undefined): Promise<boolean> => {
  const normalized = trimToUndefined(candidatePath);
  if (!normalized) {
    return false;
  }
  try {
    const stat = await fs.stat(path.join(normalized, '.git'));
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
};
