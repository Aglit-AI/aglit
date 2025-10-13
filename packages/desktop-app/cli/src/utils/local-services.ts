import type { AgentConfig } from '@aglit-ai/types';
import type { CliBootstrapServices } from '../../../api/dist';
import { initializeCliEnvironment } from '../../../api/dist';

let bootstrapPromise: Promise<CliBootstrapServices> | null = null;

async function getServices(): Promise<CliBootstrapServices> {
  if (!bootstrapPromise) {
    bootstrapPromise = initializeCliEnvironment();
  }
  return bootstrapPromise;
}

export async function fetchAgentConfig(agentId: string): Promise<AgentConfig | null> {
  try {
    const { agentManagementService } = await getServices();
    return await agentManagementService.getAgent(agentId);
  } catch (error) {
    console.warn('⚠️ [Aglit CLI] Failed to load agent config from local services:', error);
    return null;
  }
}

export async function fetchTerminalProfile(profileId: string) {
  try {
    const { terminalProfileService } = await getServices();
    return await terminalProfileService.getProfile(profileId);
  } catch (error) {
    console.warn('⚠️ [Aglit CLI] Failed to load terminal profile from local services:', error);
    return null;
  }
}

export async function getProviderInvocationService() {
  const { providerInvocationService } = await getServices();
  return providerInvocationService;
}

export async function getTerminalService() {
  const { terminalService } = await getServices();
  return terminalService;
}

export async function getWarmSessionManager() {
  const { warmSessionManager } = await getServices();
  return warmSessionManager;
}
