export type RuntimeGenerationDeployState = {
  'runtime-generations'?: {
    activeGenerationId?: string;
    generations?: Record<string, { mainPort?: number | string }>;
  };
};

const normalizePort = (port: unknown): string | null => {
  const normalizedPort = String(port ?? '').trim();
  return /^\d+$/.test(normalizedPort) ? normalizedPort : null;
};

export const readActiveRuntimeGenerationPortFromState = (
  deployState: unknown
): string | null => {
  const runtimeState = (deployState as RuntimeGenerationDeployState | null)?.[
    'runtime-generations'
  ];
  const activeGenerationId = runtimeState?.activeGenerationId;
  const mainPort = activeGenerationId
    ? runtimeState?.generations?.[activeGenerationId]?.mainPort
    : null;
  return normalizePort(mainPort);
};

export const buildServerPortCandidates = (options: {
  explicitPort?: string | null;
  activeRuntimePort?: string | null;
  candidatePorts: readonly string[];
  fallbackPort?: string | null;
}): string[] => {
  const ports = [
    options.activeRuntimePort,
    ...options.candidatePorts,
    options.explicitPort,
    options.fallbackPort,
  ];
  const dedupedPorts: string[] = [];
  for (const port of ports) {
    const normalizedPort = normalizePort(port);
    if (normalizedPort && !dedupedPorts.includes(normalizedPort)) {
      dedupedPorts.push(normalizedPort);
    }
  }
  return dedupedPorts;
};
