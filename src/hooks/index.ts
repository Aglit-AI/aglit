// Re-export all hooks for backward compatibility
export { useOAuth } from './useOAuth';
export { useTools } from './useTools';
export { useAgentTools } from './useAgentTools';
export { useToolExecution } from './useToolExecution';
export { useHealthCheck } from './useHealthCheck';

// Re-export types from the original location for backward compatibility
export type {
  MCPConnection,
  MCPTool,
  MCPProvider,
  ToolExecutionResult,
  ToolExecutionSuccess,
  ToolExecutionError,
} from '../types/toolTypes';
