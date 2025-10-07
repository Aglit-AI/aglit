import type { AgentConfig } from '@aglit-ai/types';
import type { CliBootstrapServices } from '@aglit-ai/api';
import { initializeCliEnvironment } from '@aglit-ai/api';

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
