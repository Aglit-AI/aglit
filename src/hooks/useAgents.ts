import { useCallback, useState } from 'react';
import { AgentConfig, AgentToolsResponse, AgentContextsResponse, ToolName } from '../../shared/types/agent-types';

export function useAgents() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Helper function to make HTTP requests
  const makeRequest = async (url: string, options?: RequestInit) => {
    const response = await fetch(`http://localhost:8080${url}`, {
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
      ...options,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    return response.json();
  };

  const getAgent = useCallback(async (agentId: string): Promise<AgentConfig> => {
    try {
      setLoading(true);
      setError(null);

      // Get agent configuration including tools, contexts, and autoExecuteTools
      const toolsResponse = await makeRequest(`/agents/${agentId}/tools`) as AgentToolsResponse;

      // Extract data from the response
      return {
        id: agentId,
        toolIds: toolsResponse.tools?.map(t => t.name as any) || [],
        contextsByTool: toolsResponse.contexts || {},
        autoExecuteTools: toolsResponse.autoExecuteTools || {} as Partial<Record<ToolName, boolean>>
      };
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';
      setError(errorMessage);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    getAgent,
    loading,
    error,
  };
}