import { useCallback, useState } from 'react';

import {
  AgentContextsResponse,
  AgentToolsListResponse,
  AgentToolsResponse,
  UserToolsResponse,
} from '../../shared/types/agent-types';
import { makeRequest } from '../utils/toolUtils';

// Hook for agent tool management
export function useAgentTools() {
  const [agentTools, setAgentTools] = useState<string[]>([]);
  const [agentContexts, setAgentContexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 1. Get all possible tools for a user
  const getUserTools = useCallback(async (userId: string): Promise<UserToolsResponse> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(
        `/agents/users/tools?userId=${userId}`
      )) as UserToolsResponse;
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  // 2. Get tools registered on a specific agent
  // NOTE: getAgentToolsById removed - use useGetAgent() hook to get agent data with tools

  // 3. Execute a tool based on agent configuration
  const executeAgentTool = useCallback(
    async (agentId: string, toolName: string, args: Record<string, any>, userId: string) => {
      try {
        setLoading(true);
        setError(null);

        const requestBody = {
          toolName,
          arguments: args,
          userId,
        };

        const response = await makeRequest(`/agents/agents/${agentId}/execute`, {
          method: 'POST',
          body: JSON.stringify(requestBody),
        });

        return response;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const getAgentTools = useCallback(
    async (agentId: string): Promise<AgentToolsListResponse['tools']> => {
      try {
        setLoading(true);
        setError(null);
        const response = (await makeRequest(
          `/agents/tools/agent/${agentId}`
        )) as AgentToolsListResponse;
        const tools = response.tools || [];
        setAgentTools(tools.map(t => t.name));
        return tools;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const getAgentContexts = useCallback(async (agentId: string): Promise<Record<string, string>> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(`/agents/${agentId}/contexts`)) as AgentContextsResponse;
      const contexts = response.contexts || {};
      setAgentContexts(contexts);
      return contexts;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const updateAgentTools = useCallback(
    async (
      agentId: string,
      toolIds: string[],
      contextsByTool?: Record<string, string>,
      autoExecuteTools?: Record<string, boolean>,
      toolFlags?: Record<string, Record<string, any>>
    ): Promise<boolean> => {
      try {
        setError(null);
        const response = (await makeRequest(`/agents/${agentId}/tools`, {
          method: 'PUT',
          body: JSON.stringify({
            toolIds,
            contexts: contextsByTool || {},
            autoExecuteTools: autoExecuteTools || {},
            toolFlags: toolFlags || {},
          }),
        })) as { success?: boolean };
        return !!response?.success;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    agentTools,
    agentContexts,
    loading,
    error,
    getUserTools,
    executeAgentTool,
    getAgentTools,
    getAgentContexts,
    updateAgentTools,
  };
}
