import type { WorkspaceHostRegistration, WorkspaceResourceSpec } from '@aglit-ai/types';

const canFitResources = (
  host: WorkspaceHostRegistration,
  resources: WorkspaceResourceSpec
): boolean => {
  if (host.usage.runningWorkspaces >= host.capacity.maxRunningWorkspaces) {
    return false;
  }

  const availableCpu = host.capacity.cpuThreads - host.usage.cpuThreadsReserved;
  const availableMemory = host.capacity.memoryMb - host.usage.memoryMbReserved;
  const availableDisk = host.capacity.diskGb - host.usage.diskGbReserved;

  return (
    availableCpu >= resources.vcpuCount &&
    availableMemory >= resources.memoryMb &&
    availableDisk >= resources.diskGb
  );
};

const computeHostScore = (
  host: WorkspaceHostRegistration,
  resources: WorkspaceResourceSpec
): number => {
  const availableCpu =
    host.capacity.cpuThreads - host.usage.cpuThreadsReserved - resources.vcpuCount;
  const availableMemory = host.capacity.memoryMb - host.usage.memoryMbReserved - resources.memoryMb;
  const availableDisk = host.capacity.diskGb - host.usage.diskGbReserved - resources.diskGb;

  return availableMemory * 10 + availableCpu * 5 + availableDisk;
};

export class WorkspaceHostRegistryService {
  private readonly hosts = new Map<string, WorkspaceHostRegistration>();

  registerHost(host: WorkspaceHostRegistration): WorkspaceHostRegistration {
    this.hosts.set(host.hostId, structuredClone(host));
    return this.getHostOrThrow(host.hostId);
  }

  listHosts(): WorkspaceHostRegistration[] {
    return Array.from(this.hosts.values()).map(host => structuredClone(host));
  }

  getHost(hostId: string): WorkspaceHostRegistration | null {
    const host = this.hosts.get(hostId);
    return host ? structuredClone(host) : null;
  }

  pickHost(resources: WorkspaceResourceSpec): WorkspaceHostRegistration | null {
    const candidates = this.listHosts().filter(host => canFitResources(host, resources));
    if (candidates.length === 0) {
      return null;
    }

    candidates.sort(
      (left, right) => computeHostScore(right, resources) - computeHostScore(left, resources)
    );
    return candidates[0] ?? null;
  }

  reserveResources(hostId: string, resources: WorkspaceResourceSpec): WorkspaceHostRegistration {
    const host = this.getHostOrThrow(hostId);
    if (!canFitResources(host, resources)) {
      throw new Error(`Host ${hostId} does not have enough remaining capacity`);
    }

    host.usage.runningWorkspaces += 1;
    host.usage.cpuThreadsReserved += resources.vcpuCount;
    host.usage.memoryMbReserved += resources.memoryMb;
    host.usage.diskGbReserved += resources.diskGb;
    host.lastHeartbeatAt = new Date().toISOString();
    this.hosts.set(hostId, host);
    return structuredClone(host);
  }

  releaseResources(hostId: string, resources: WorkspaceResourceSpec): WorkspaceHostRegistration {
    const host = this.getHostOrThrow(hostId);
    host.usage.runningWorkspaces = Math.max(0, host.usage.runningWorkspaces - 1);
    host.usage.cpuThreadsReserved = Math.max(
      0,
      host.usage.cpuThreadsReserved - resources.vcpuCount
    );
    host.usage.memoryMbReserved = Math.max(0, host.usage.memoryMbReserved - resources.memoryMb);
    host.usage.diskGbReserved = Math.max(0, host.usage.diskGbReserved - resources.diskGb);
    host.lastHeartbeatAt = new Date().toISOString();
    this.hosts.set(hostId, host);
    return structuredClone(host);
  }

  private getHostOrThrow(hostId: string): WorkspaceHostRegistration {
    const host = this.hosts.get(hostId);
    if (!host) {
      throw new Error(`Unknown workspace host: ${hostId}`);
    }
    return structuredClone(host);
  }
}
