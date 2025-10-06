import type { AgentConfig } from '@aglit-ai/types';
import { AgentManagementService, FileStorageManager, TerminalProfileService } from '@aglit-ai/api';

let storageManager: FileStorageManager | null = null;
let agentServicePromise: Promise<AgentManagementService> | null = null;
let terminalProfileServicePromise: Promise<TerminalProfileService> | null = null;

function getStorageManager(): FileStorageManager {
  if (!storageManager) {
    storageManager = new FileStorageManager();
  }
  return storageManager;
}

async function getAgentService(): Promise<AgentManagementService> {
  if (!agentServicePromise) {
    agentServicePromise = (async () => {
      const service = new AgentManagementService(null, getStorageManager());
      await service.initializeAsync();
      return service;
    })();
  }
  return agentServicePromise;
}

async function getTerminalProfileService(): Promise<TerminalProfileService> {
  if (!terminalProfileServicePromise) {
    terminalProfileServicePromise = Promise.resolve(new TerminalProfileService(getStorageManager()));
  }
  return terminalProfileServicePromise;
}

export async function fetchAgentConfig(agentId: string): Promise<AgentConfig | null> {
  try {
    const service = await getAgentService();
    return await service.getAgent(agentId);
  } catch (error) {
    console.warn('⚠️ [Aglit CLI] Failed to load agent config from local services:', error);
    return null;
  }
}

type TerminalProfileResult = Awaited<ReturnType<TerminalProfileService['getProfile']>>;

export async function fetchTerminalProfile(profileId: string): Promise<TerminalProfileResult> {
  try {
    const service = await getTerminalProfileService();
    return await service.getProfile(profileId);
  } catch (error) {
    console.warn('⚠️ [Aglit CLI] Failed to load terminal profile from local services:', error);
    return null;
  }
}
