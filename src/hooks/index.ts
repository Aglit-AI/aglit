// Re-export all hooks for backward compatibility
export { useOAuth } from './useOAuth';
export { useToolExecution } from './useToolExecution';
export { useHealthCheck } from './useHealthCheck';

// User hooks
export {
  useGetUserTools,
  useAllTools,
  useUserContext,
  type UserTier,
  type UserSubscription,
  canAccessPersonalAgents,
  canAccessTeamAgents,
  canAccessOrgAgents,
  hasFullPersonalAccess,
  hasFullTeamAccess,
  hasFullOrgAccess,
  getUpgradeMessage,
} from './useUser';

// Agent management hooks
export {
  useAgents,
  useGetAgent,
  useUpdateAgent,
  useUpdateAgentTools,
  useExecuteAgentTool,
  useGetAgentTools,
  useGetAgentContexts,
} from './useAgents';

// Re-export types from the original location for backward compatibility
export type {
  MCPConnection,
  MCPTool,
  MCPProvider,
  ToolExecutionResult,
  ToolExecutionSuccess,
  ToolExecutionError,
} from '../types/toolTypes';
