export interface ContainerPrewarmAgentOverride {
  warmContainers?: number;
  memoryLimitMb?: number;
  cpuLimit?: number;
}

export interface ContainerPrewarmConfig {
  enabled: boolean;
  warmContainersPerAgent: number;
  defaultAgents: string[];
  idleTtlMs: number;
  maxGlobalWarmContainers: number;
  memoryLimitMb: number;
  cpuLimit: number;
  agentOverrides: Record<string, ContainerPrewarmAgentOverride>;
}

const toNumber = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseList = (value: string | undefined): string[] => {
  if (!value) {
    return [];
  }
  return value
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
};

const defaultAgents = (() => {
  const envList = parseList(process.env.AGLIT_CONTAINER_WARM_AGENTS);
  if (envList.length > 0) {
    return envList;
  }
  return ['browser-explorer', 'agent-builder', 'tool-builder', 'executive-assistant-default-apple'];
})();

export const containerPrewarmConfig: ContainerPrewarmConfig = {
  enabled: process.env.AGLIT_CONTAINER_WARM_ENABLED !== '0',
  warmContainersPerAgent: toNumber(process.env.AGLIT_CONTAINER_WARM_PER_AGENT, 1),
  defaultAgents,
  idleTtlMs: toNumber(process.env.AGLIT_CONTAINER_WARM_IDLE_TTL_MS, 5 * 60 * 1000),
  maxGlobalWarmContainers: toNumber(
    process.env.AGLIT_CONTAINER_WARM_MAX_GLOBAL,
    Math.max(defaultAgents.length, 32)
  ),
  memoryLimitMb: toNumber(process.env.AGLIT_CONTAINER_WARM_MEMORY_MB, 192),
  cpuLimit: toNumber(process.env.AGLIT_CONTAINER_WARM_CPU_LIMIT, 0.5),
  agentOverrides: {},
};

export const isContainerPrewarmEnabled = (): boolean => {
  // Check environment variable directly to handle runtime changes (e.g., CLI setting it to '0')
  if (process.env.AGLIT_CONTAINER_WARM_ENABLED === '0') {
    return false;
  }
  return containerPrewarmConfig.enabled;
};

export const getWarmCountForAgent = (agentId: string): number => {
  const override = containerPrewarmConfig.agentOverrides[agentId];
  if (override?.warmContainers !== undefined) {
    return Math.max(0, override.warmContainers);
  }
  return Math.max(0, containerPrewarmConfig.warmContainersPerAgent);
};

export const getMemoryLimitForAgent = (agentId: string): number => {
  const override = containerPrewarmConfig.agentOverrides[agentId];
  if (override?.memoryLimitMb !== undefined) {
    return Math.max(64, override.memoryLimitMb);
  }
  return Math.max(64, containerPrewarmConfig.memoryLimitMb);
};

export const getCpuLimitForAgent = (agentId: string): number => {
  const override = containerPrewarmConfig.agentOverrides[agentId];
  if (override?.cpuLimit !== undefined) {
    return Math.max(0.1, override.cpuLimit);
  }
  return Math.max(0.1, containerPrewarmConfig.cpuLimit);
};
