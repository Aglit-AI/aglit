import { promises as fs } from 'fs';
import path from 'path';

import type { AgentConfig, Task } from '@aglit-ai/types';

import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { getLocalSessionDeviceId } from '../../../../chat/session-config-utils';
import {
  getManagedWorkspaceDeviceAssignments,
  listPackageReferences,
  type PackageReferenceRecord,
} from '../../../../workspace/workspace-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const WORKSPACE_TASK_SOURCE_PREFIX = 'workspace:';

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

const parseManagedSourceWorkspaceId = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return trimToUndefined(record.workspaceId);
};

const resolveDefaultWorkspaceIdFromReferences = (
  references: PackageReferenceRecord[]
): string | undefined => {
  const enabled = references.filter(reference => reference.enabled !== false);
  // Choosing the highest-scoring package could silently route a team operation
  // into another workspace. Setup must resolve ambiguity before tools can run.
  return enabled.length === 1 ? trimToUndefined(enabled[0].id) : undefined;
};

const readSessionWorkspaceId = async (
  storageManager: FileStorageManager,
  context?: ToolExecutionContext
): Promise<string | undefined> => {
  const agentId = trimToUndefined(context?.agentId);
  const sessionId = trimToUndefined(context?.sessionId);
  if (!agentId || !sessionId) {
    return undefined;
  }

  const configPath = storageManager.getFullFilePath([
    'agents',
    agentId,
    'sessions',
    sessionId,
    'session-config.json',
  ]);

  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { workspaceId?: unknown };
    return trimToUndefined(parsed.workspaceId);
  } catch {
    return undefined;
  }
};

export type ResolvedWorkspaceScope = {
  workspaceId?: string;
  defaultWorkspaceId?: string;
  workspaceIdSource?: 'session' | 'default';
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
  // Tool callers do not choose tenant scope. Only persisted session context and
  // an unambiguous configured team reference may supply the workspace.
  void args;

  const [sessionWorkspaceId, references] = await Promise.all([
    readSessionWorkspaceId(storageManager, context),
    listPackageReferences(storageManager),
  ]);
  let defaultWorkspaceId = resolveDefaultWorkspaceIdFromReferences(references);
  if (!sessionWorkspaceId && !defaultWorkspaceId) {
    // Settings and other sessionless local callers still belong to the runtime's
    // configured team. The device assignment routes scope; it does not grant access.
    const deviceId = getLocalSessionDeviceId();
    const matches: string[] = [];
    for (const reference of references.filter(reference => reference.enabled !== false)) {
      const assignments = await getManagedWorkspaceDeviceAssignments(storageManager, reference.id);
      if (assignments.some(assignment => assignment.primaryLaptopDeviceId === deviceId))
        matches.push(reference.id);
    }
    if (matches.length === 1) defaultWorkspaceId = matches[0];
  }
  if (
    !sessionWorkspaceId &&
    !defaultWorkspaceId &&
    references.some(reference => reference.enabled !== false)
  ) {
    throw new Error('Team workspace is ambiguous. Complete team setup before using tools.');
  }

  return {
    workspaceId: sessionWorkspaceId || defaultWorkspaceId,
    defaultWorkspaceId,
    workspaceIdSource: sessionWorkspaceId ? 'session' : defaultWorkspaceId ? 'default' : undefined,
  };
};

export const getAgentWorkspaceId = (
  agent: AgentConfig | null | undefined,
  fallbackWorkspaceId?: string
): string | undefined => {
  if (!agent || typeof agent !== 'object') {
    return fallbackWorkspaceId;
  }
  const record = agent as unknown as Record<string, unknown>;
  return (
    parseManagedSourceWorkspaceId(record.managedSource) ||
    trimToUndefined(record.workspaceId) ||
    fallbackWorkspaceId
  );
};

export const getTaskWorkspaceId = (
  task: Task | null | undefined,
  fallbackWorkspaceId?: string
): string | undefined => {
  const explicitWorkspaceId = getExplicitTaskWorkspaceId(task);
  if (explicitWorkspaceId) {
    return explicitWorkspaceId;
  }
  return fallbackWorkspaceId;
};

export const getExplicitTaskWorkspaceId = (task: Task | null | undefined): string | undefined => {
  if (!task || typeof task !== 'object') {
    return undefined;
  }
  const record = task as Record<string, unknown>;
  const workspaceId = trimToUndefined(record.workspaceId);
  if (workspaceId) {
    return workspaceId;
  }

  const managedWorkspaceId = parseManagedSourceWorkspaceId(record.managedSource);
  if (managedWorkspaceId) {
    return managedWorkspaceId;
  }

  const source = trimToUndefined(record.source);
  if (source && source.toLowerCase().startsWith(WORKSPACE_TASK_SOURCE_PREFIX)) {
    return trimToUndefined(source.slice(WORKSPACE_TASK_SOURCE_PREFIX.length));
  }

  return undefined;
};

export const isTaskAccessibleForWorkspaceScope = (
  task: Task | null | undefined,
  scopedWorkspaceId?: string,
  defaultWorkspaceId?: string,
  options?: { strict?: boolean }
): boolean => {
  const normalizedScopedWorkspaceId = trimToUndefined(scopedWorkspaceId);
  if (!normalizedScopedWorkspaceId) {
    return true;
  }

  const explicitWorkspaceId = getExplicitTaskWorkspaceId(task);
  if (explicitWorkspaceId) {
    return explicitWorkspaceId === normalizedScopedWorkspaceId;
  }

  if (options?.strict) {
    return false;
  }

  const normalizedDefaultWorkspaceId = trimToUndefined(defaultWorkspaceId);
  return Boolean(
    normalizedDefaultWorkspaceId && normalizedScopedWorkspaceId === normalizedDefaultWorkspaceId
  );
};

export const buildTaskWorkspaceSource = (workspaceId?: string): string | undefined => {
  const normalized = trimToUndefined(workspaceId);
  return normalized ? `${WORKSPACE_TASK_SOURCE_PREFIX}${normalized}` : undefined;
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
