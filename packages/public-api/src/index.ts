/**
 * Subdomain Verifier Package
 *
 * Exports all core components for use in different environments
 */

// Services
export {
  SubdomainManagementService,
  ManagementServiceConfig,
} from './core/services/subdomain-management-service';
export { FetchWorkspaceHostAgentClient } from './core/services/host-agent-client';
export { KvWorkspaceOrchestratorStore } from './core/services/kv-workspace-orchestrator-store';
export { WorkspaceHostRegistryService } from './core/services/workspace-host-registry-service';
export {
  InMemoryWorkspaceOrchestratorStore,
  WorkspaceOrchestratorService,
} from './core/services/workspace-orchestrator-service';
// export { UserInformationService } from './user-information-service'; // Temporarily disabled due to missing types
// export { SubscriptionService } from './subscription-service'; // Temporarily disabled due to missing types

// Workers
export { default as SubdomainManagementWorker } from './worker/subdomain-management-worker';
export { default as SpoofManagementWorker } from './worker/spoof-management-worker';
export { default as UserManagementWorker } from './worker/user-management-worker';
