import { useCallback, useState } from 'react';

import {
  AllToolsResponse,
  AvailableToolsResponse,
  ToolCategoriesResponse,
} from '../../shared/types/agent-types';
import { MCPTool } from '../types/toolTypes';
import { makeRequest, normalizeToolObject } from '../utils/toolUtils';

// Re-export all hooks and types for backward compatibility
export { useOAuth } from './useOAuth';
export { useAgentTools } from './useAgentTools';
export { useToolExecution } from './useToolExecution';
export { useHealthCheck } from './useHealthCheck';

// Re-export types
export type {
  MCPConnection,
  MCPTool,
  MCPProvider,
  ToolExecutionResult,
  ToolExecutionSuccess,
  ToolExecutionError,
} from '../types/toolTypes';

// Hook for tool discovery and management
export function useTools() {
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [categories, setCategories] = useState<Array<{ category: string; count: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAllTools = useCallback(async (agentId?: string): Promise<MCPTool[]> => {
    try {
      setLoading(true);
      setError(null);
      // Always fetch all available tools for the AgentsPage
      // The agentId parameter is used to show which tools are currently selected for that agent
      const path = '/agents/tools';
      const response = (await makeRequest(path)) as AllToolsResponse;
      // Handle both old and new response formats
      const rawTools = response.tools || response.availableTools || [];
      // API should provide id already, but fallback to name if needed for backwards compatibility
      const tools = rawTools.map(normalizeToolObject);
      setTools(tools);
      return tools;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const getToolCategories = useCallback(async (): Promise<
    Array<{ category: string; count: number }>
  > => {
    try {
      setError(null);
      const response = (await makeRequest('/tools/categories')) as ToolCategoriesResponse;
      setCategories(response.categories);
      return response.categories;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    }
  }, []);

  const getAvailableTools = useCallback(
    async (userId: string): Promise<{ available: MCPTool[]; unavailable: MCPTool[] }> => {
      try {
        setError(null);
        const response = (await makeRequest(`/tools/available`)) as AvailableToolsResponse;
        const available = (response.tools || response.availableTools || []).map(
          normalizeToolObject
        );
        const unavailable = (response.unavailableTools || []).map(normalizeToolObject);
        return {
          available,
          unavailable,
        };
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    tools,
    categories,
    loading,
    error,
    getAllTools,
    getToolCategories,
    getAvailableTools,
  };
}
