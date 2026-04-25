import type { KVNamespace } from '@cloudflare/workers-types';
import type { WorkspaceAssignmentScopeType, WorkspaceRecord } from '@aglit-ai/types';
import type { WorkspaceOrchestratorStore } from './workspace-orchestrator-service';

const DEVICE_INSTANCE_RECORD_PREFIX = 'device-instance:record:';
const DEVICE_INSTANCE_USER_PREFIX = 'device-instance:user:';
const DEVICE_INSTANCE_ASSIGNMENT_PREFIX = 'device-instance:assignment:';

const LEGACY_WORKSPACE_RECORD_PREFIX = 'persistent-workspace:record:';
const LEGACY_WORKSPACE_USER_PREFIX = 'persistent-workspace:user:';
const LEGACY_WORKSPACE_ASSIGNMENT_PREFIX = 'persistent-workspace:assignment:';

const buildWorkspaceRecordKey = (workspaceId: string): string =>
  `${DEVICE_INSTANCE_RECORD_PREFIX}${workspaceId}`;

const buildLegacyWorkspaceRecordKey = (workspaceId: string): string =>
  `${LEGACY_WORKSPACE_RECORD_PREFIX}${workspaceId}`;

const buildWorkspaceUserKey = (userId: string): string => `${DEVICE_INSTANCE_USER_PREFIX}${userId}`;

const buildLegacyWorkspaceUserKey = (userId: string): string =>
  `${LEGACY_WORKSPACE_USER_PREFIX}${userId}`;

const buildWorkspaceAssignmentKey = (
  userId: string,
  scopeType: WorkspaceAssignmentScopeType,
  scopeId: string | null
): string =>
  `${DEVICE_INSTANCE_ASSIGNMENT_PREFIX}${scopeType}:${encodeURIComponent(scopeId ?? '__personal__')}:${userId}`;

const buildLegacyWorkspaceAssignmentKey = (
  userId: string,
  scopeType: WorkspaceAssignmentScopeType,
  scopeId: string | null
): string =>
  `${LEGACY_WORKSPACE_ASSIGNMENT_PREFIX}${scopeType}:${encodeURIComponent(scopeId ?? '__personal__')}:${userId}`;

export class KvWorkspaceOrchestratorStore implements WorkspaceOrchestratorStore {
  constructor(private readonly kv: KVNamespace) {}

  async saveWorkspace(record: WorkspaceRecord): Promise<void> {
    await Promise.all([
      this.kv.put(buildWorkspaceRecordKey(record.workspaceId), JSON.stringify(record)),
      this.kv.put(buildWorkspaceUserKey(record.userId), record.workspaceId),
      this.kv.put(
        buildWorkspaceAssignmentKey(
          record.userId,
          record.assignmentScopeType,
          record.assignmentScopeId
        ),
        record.workspaceId
      ),
    ]);
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null> {
    const raw =
      (await this.kv.get(buildWorkspaceRecordKey(workspaceId))) ||
      (await this.kv.get(buildLegacyWorkspaceRecordKey(workspaceId)));
    return raw ? (JSON.parse(raw) as WorkspaceRecord) : null;
  }

  async getWorkspaceByUserId(userId: string): Promise<WorkspaceRecord | null> {
    const workspaceId =
      (await this.kv.get(buildWorkspaceUserKey(userId))) ||
      (await this.kv.get(buildLegacyWorkspaceUserKey(userId)));
    return workspaceId ? this.getWorkspace(workspaceId) : null;
  }

  async getWorkspaceByAssignment(
    userId: string,
    scopeType: WorkspaceAssignmentScopeType,
    scopeId: string | null
  ): Promise<WorkspaceRecord | null> {
    const workspaceId =
      (await this.kv.get(buildWorkspaceAssignmentKey(userId, scopeType, scopeId))) ||
      (await this.kv.get(buildLegacyWorkspaceAssignmentKey(userId, scopeType, scopeId)));
    return workspaceId ? this.getWorkspace(workspaceId) : null;
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const record = await this.getWorkspace(workspaceId);
    await Promise.all([
      this.kv.delete(buildWorkspaceRecordKey(workspaceId)),
      this.kv.delete(buildLegacyWorkspaceRecordKey(workspaceId)),
    ]);
    if (record) {
      await Promise.all([
        this.kv.delete(buildWorkspaceUserKey(record.userId)),
        this.kv.delete(buildLegacyWorkspaceUserKey(record.userId)),
        this.kv.delete(
          buildWorkspaceAssignmentKey(
            record.userId,
            record.assignmentScopeType,
            record.assignmentScopeId
          )
        ),
        this.kv.delete(
          buildLegacyWorkspaceAssignmentKey(
            record.userId,
            record.assignmentScopeType,
            record.assignmentScopeId
          )
        ),
      ]);
    }
  }
}
