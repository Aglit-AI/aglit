export type PersistentPublisherOrchestrationRequest = {
  agentId: string;
  deviceId: string;
  displayId?: number | null;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
  sessionId: string;
  workspaceId: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  viewerSessionId?: string;
  forceRestart?: boolean;
  publicApiBaseUrl?: string;
};

type PersistentPublisherOrchestrator = (
  request: PersistentPublisherOrchestrationRequest
) => Promise<void>;

let localOrchestrator: PersistentPublisherOrchestrator | null = null;

export const registerLocalPersistentPublisherOrchestrator = (
  orchestrator: PersistentPublisherOrchestrator | null
): void => {
  localOrchestrator = orchestrator;
};

export const orchestrateLocalPersistentPublisher = async (
  request: PersistentPublisherOrchestrationRequest
): Promise<boolean> => {
  if (!localOrchestrator) return false;
  await localOrchestrator(request);
  return true;
};
