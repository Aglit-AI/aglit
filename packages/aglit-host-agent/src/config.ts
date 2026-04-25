export interface HostAgentConfig {
  mode: 'memory' | 'podman-qemu';
  hostId: string;
  displayName: string;
  zone: string;
  bindHost: string;
  port: number;
  publicBaseUrl: string | null;
  authToken: string | null;
  podmanMachineName: string;
  workspaceRootDir: string;
  runtimeShareDir: string;
  capacity: {
    cpuThreads: number;
    memoryMb: number;
    diskGb: number;
    maxRunningWorkspaces: number;
  };
}

export const loadHostAgentConfigFromEnv = (
  env: NodeJS.ProcessEnv = process.env
): HostAgentConfig => ({
  mode:
    env.AGLIT_HOST_AGENT_MODE?.trim().toLowerCase() === 'podman-qemu' ? 'podman-qemu' : 'memory',
  hostId: env.AGLIT_HOST_AGENT_ID?.trim() || 'local-host',
  displayName: env.AGLIT_HOST_AGENT_NAME?.trim() || 'Local Workspace Host',
  zone: env.AGLIT_HOST_AGENT_ZONE?.trim() || 'local',
  bindHost: env.AGLIT_HOST_AGENT_BIND_HOST?.trim() || '0.0.0.0',
  port: Number.parseInt(env.AGLIT_HOST_AGENT_PORT || '4010', 10),
  publicBaseUrl: env.AGLIT_HOST_AGENT_PUBLIC_BASE_URL?.trim() || null,
  authToken: env.AGLIT_HOST_AGENT_TOKEN?.trim() || null,
  podmanMachineName: env.AGLIT_HOST_AGENT_PODMAN_MACHINE?.trim() || 'podman-machine-default',
  workspaceRootDir:
    env.AGLIT_HOST_AGENT_WORKSPACE_ROOT_DIR?.trim() || '/home/user/aglit-vms/workspaces',
  runtimeShareDir:
    env.AGLIT_HOST_AGENT_RUNTIME_SHARE_DIR?.trim() || '/home/user/aglit-ai-vmbuild-min',
  capacity: {
    cpuThreads: Number.parseInt(env.AGLIT_HOST_AGENT_CPU_THREADS || '20', 10),
    memoryMb: Number.parseInt(env.AGLIT_HOST_AGENT_MEMORY_MB || '32768', 10),
    diskGb: Number.parseInt(env.AGLIT_HOST_AGENT_DISK_GB || '1000', 10),
    maxRunningWorkspaces: Number.parseInt(env.AGLIT_HOST_AGENT_MAX_RUNNING || '8', 10),
  },
});
