import { useCallback, useState } from 'react';

import { typedApi } from '../api/desktop-api';
import { executeTool } from '../hooks/useToolsAPI';

type SetupStatus = 'idle' | 'running' | 'success' | 'error';

export interface RemoteAccessResult {
  subdomain: string;
  domain: string;
  publicKey: string;
  publicChatUrl?: string | null;
  tunnel?: {
    id: string;
    url: string;
    status: string;
  } | null;
}

interface DomainSetupState {
  status: SetupStatus;
  progress: number;
  statusMessage: string;
  error: string | null;
}

const INITIAL_STATE: DomainSetupState = {
  status: 'idle',
  progress: 0,
  statusMessage: '',
  error: null,
};

function parseErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;

    if (typeof record.error === 'string' && record.error.trim().length > 0) {
      return record.error;
    }

    if (typeof record.message === 'string' && record.message.trim().length > 0) {
      return record.message;
    }
  }
  return fallback;
}

export function useDomainSetup(agentId?: string) {
  const [state, setState] = useState<DomainSetupState>(INITIAL_STATE);

  const reset = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  const setupRemoteAccess = useCallback(
    async (type: 'mcp' | 'public-chat' | 'chat' = 'mcp'): Promise<RemoteAccessResult | null> => {
      if (!agentId) {
        const message = 'Agent ID is required to enable remote access.';
        setState({
          status: 'error',
          progress: 0,
          statusMessage: message,
          error: message,
        });
        return null;
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type;

      setState({
        status: 'running',
        progress: 0,
        statusMessage: `Initializing secure remote ${normalizedType === 'public-chat' ? 'chat' : 'MCP'}...`,
        error: null,
      });

      try {
        setState(prev => ({
          ...prev,
          progress: 25,
          statusMessage: `Configuring agent for remote ${normalizedType === 'public-chat' ? 'chat' : 'MCP'}...`,
        }));

        if (normalizedType === 'public-chat') {
          const result = await executeTool({
            toolName: 'p1_chat',
            args: { action: 'publish', agent_id: agentId },
            x_aglit_ai_tool_reason: 'UI: Publish public chat',
          });

          if (!result.success || !result.data) {
            throw new Error(result.error || 'Failed to publish public chat');
          }

          const tunnelUrl =
            typeof result.data.tunnelUrl === 'string' ? result.data.tunnelUrl : undefined;
          const subdomain =
            typeof result.data.subdomain === 'string' ? result.data.subdomain : undefined;
          const domain = typeof result.data.domain === 'string' ? result.data.domain : undefined;
          const publicKey =
            typeof result.data.publicKey === 'string' ? result.data.publicKey : undefined;
          const publicChatUrl =
            typeof result.data.publicChatUrl === 'string' ? result.data.publicChatUrl : undefined;

          if (!subdomain || !publicKey) {
            throw new Error('Public chat configuration is missing required fields.');
          }

          setState({
            status: 'success',
            progress: 100,
            statusMessage: 'Remote chat enabled successfully.',
            error: null,
          });

          return {
            publicKey,
            subdomain,
            domain: domain || `${subdomain}.aglit.ai`,
            publicChatUrl,
            tunnel: tunnelUrl
              ? {
                  id: 'public-chat',
                  url: tunnelUrl,
                  status: 'running',
                }
              : undefined,
          };
        }

        const data = await typedApi.post('/remote-access/configure', {
          agentId,
          type: normalizedType,
        } as { agentId?: string; type?: string });

        const { success, publicKey, subdomain, domain, tunnel } = data as {
          success?: boolean;
          publicKey?: string;
          subdomain?: string;
          domain?: string;
          tunnel?: RemoteAccessResult['tunnel'];
        };

        if (!success || !publicKey || !subdomain) {
          throw new Error(parseErrorMessage(data, 'Failed to configure remote access'));
        }

        setState({
          status: 'success',
          progress: 100,
          statusMessage: 'Remote MCP enabled successfully.',
          error: null,
        });

        return {
          publicKey,
          subdomain,
          domain: domain || `${subdomain}.aglit.ai`, // Use provided domain or construct default
          tunnel,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to enable remote access';
        setState({
          status: 'error',
          progress: 0,
          statusMessage: message,
          error: message,
        });
        return null;
      }
    },
    [agentId]
  );

  const unpublishRemoteAccess = useCallback(
    async (type: 'mcp' | 'public-chat' | 'chat' = 'public-chat'): Promise<boolean> => {
      if (!agentId) {
        const message = 'Agent ID is required to unpublish remote access.';
        setState({
          status: 'error',
          progress: 0,
          statusMessage: message,
          error: message,
        });
        return false;
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type;

      setState({
        status: 'running',
        progress: 0,
        statusMessage: 'Unpublishing agent...',
        error: null,
      });

      try {
        if (normalizedType === 'public-chat') {
          const result = await executeTool({
            toolName: 'p1_chat',
            args: { action: 'unpublish', agent_id: agentId },
            x_aglit_ai_tool_reason: 'UI: Unpublish public chat',
          });

          if (!result.success) {
            throw new Error(result.error || 'Unpublish operation failed');
          }

          setState({
            status: 'success',
            progress: 100,
            statusMessage: 'Agent unpublished successfully',
            error: null,
          });

          return true;
        }

        setState(prev => ({
          ...prev,
          progress: 50,
          statusMessage: 'Disabling remote access and cleaning up tunnels...',
        }));

        const data = (await typedApi.post('/remote-access/unpublish', {
          agentId,
          type: 'public-chat',
        } as { agentId?: string; type?: string })) as { success: boolean; message?: string };

        if (!data.success) {
          throw new Error(data.message || 'Unpublish operation failed');
        }

        setState({
          status: 'success',
          progress: 100,
          statusMessage: 'Agent unpublished successfully',
          error: null,
        });

        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to unpublish agent';
        setState({
          status: 'error',
          progress: 0,
          statusMessage: message,
          error: message,
        });
        return false;
      }
    },
    [agentId]
  );

  return {
    setupRemoteAccess,
    unpublishRemoteAccess,
    reset,
    status: state.status,
    progress: state.progress,
    statusMessage: state.statusMessage,
    error: state.error,
  };
}
