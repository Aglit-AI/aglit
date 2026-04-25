export type WorkspaceVmState =
  | 'allocated'
  | 'provisioning'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'idle'
  | 'suspended'
  | 'failed'
  | 'deleting';

export type WorkspaceDisplayProtocol = 'novnc' | 'kasmvnc' | 'rdp' | 'none';

export type WorkspaceGuestImage = 'ubuntu-desktop-stable';

export type WorkspaceAssignmentScopeType = 'personal' | 'company' | 'organization' | 'team';

export type WorkspaceRoutingTargetType = 'physical_device' | 'persistent_vm';
export type WorkspaceRemoteDeviceBackingType = 'host_machine' | 'persistent_vm';

export interface WorkspaceResourceSpec {
  vcpuCount: number;
  memoryMb: number;
  diskGb: number;
}

export interface WorkspaceHostCapacity {
  cpuThreads: number;
  memoryMb: number;
  diskGb: number;
  maxRunningWorkspaces: number;
}

export interface WorkspaceHostUsage {
  runningWorkspaces: number;
  cpuThreadsReserved: number;
  memoryMbReserved: number;
  diskGbReserved: number;
}

export interface WorkspaceHostRegistration {
  hostId: string;
  baseUrl: string;
  zone: string;
  displayName: string;
  capacity: WorkspaceHostCapacity;
  usage: WorkspaceHostUsage;
  supportsSnapshots: boolean;
  supportedGuestImages: WorkspaceGuestImage[];
  lastHeartbeatAt: string;
}

export interface WorkspaceConnectionInfo {
  workspaceId: string;
  protocol: WorkspaceDisplayProtocol;
  url: string | null;
  token: string | null;
  expiresAt: string | null;
  agentApiBaseUrl?: string | null;
}

export interface PhysicalDeviceWorkspaceRoutingTarget {
  targetType: 'physical_device';
  deviceId: string | null;
  backingType: WorkspaceRemoteDeviceBackingType;
  scopeType?: Extract<WorkspaceAssignmentScopeType, 'company' | 'organization' | 'team'> | null;
  scopeId?: string | null;
  workspaceId: string | null;
  hostId: string | null;
  vmExternalId: string | null;
  state: WorkspaceVmState | null;
  connectionInfo: WorkspaceConnectionInfo | null;
}
export type WorkspaceRoutingTarget = PhysicalDeviceWorkspaceRoutingTarget;

export interface WorkspaceRecord {
  workspaceId: string;
  userId: string;
  assignmentScopeType: WorkspaceAssignmentScopeType;
  assignmentScopeId: string | null;
  hostId: string | null;
  vmExternalId: string | null;
  state: WorkspaceVmState;
  guestImage: WorkspaceGuestImage;
  resources: WorkspaceResourceSpec;
  persistentDiskPath: string | null;
  createdAt: string;
  updatedAt: string;
  lastStartedAt: string | null;
  lastSeenAt: string | null;
  connectionInfo: WorkspaceConnectionInfo | null;
}

export interface AllocateWorkspaceInput {
  userId: string;
  workspaceId?: string;
  assignmentScopeType?: WorkspaceAssignmentScopeType;
  assignmentScopeId?: string | null;
  guestImage?: WorkspaceGuestImage;
  resources?: Partial<WorkspaceResourceSpec>;
}

export interface HostAgentWorkspaceDefinition {
  workspaceId: string;
  userId: string;
  guestImage: WorkspaceGuestImage;
  resources: WorkspaceResourceSpec;
}

export interface HostAgentWorkspaceStatus {
  workspaceId: string;
  vmExternalId: string | null;
  state: WorkspaceVmState;
  persistentDiskPath: string | null;
  connectionInfo: WorkspaceConnectionInfo | null;
  updatedAt: string;
}

export interface HostAgentSnapshotResult {
  workspaceId: string;
  snapshotId: string;
  createdAt: string;
}

export interface WorkspaceHostCapabilities {
  hostId: string;
  displayName: string;
  capacity: WorkspaceHostCapacity;
  usage: WorkspaceHostUsage;
  supportsSnapshots: boolean;
  supportedGuestImages: WorkspaceGuestImage[];
}

export type HostAgentCapabilities = WorkspaceHostCapabilities;
