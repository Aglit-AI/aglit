import { useCallback, useState } from 'react';

import { getApiUrl } from '../config/api';

type SetupStatus = 'idle' | 'running' | 'success' | 'error';

export interface RemoteAccessResult {
  subdomain: string;
  domain: string;
  publicKey: string;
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

async function readJsonSafe<T = any>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function useDomainSetup(agentId?: string) {
  const [state, setState] = useState<DomainSetupState>(INITIAL_STATE);

  const reset = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  const setupRemoteAccess = useCallback(async (): Promise<RemoteAccessResult | null> => {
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

    setState({
      status: 'running',
      progress: 0,
      statusMessage: 'Initializing secure remote access...',
      error: null,
    });

    try {
      setState(prev => ({
        ...prev,
        progress: 25,
        statusMessage: 'Configuring agent for remote access...',
      }));

      // Use the modern unified API endpoint
      const response = await fetch(getApiUrl('/system/configure-agent-remote'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      });

      const data = await readJsonSafe(response);
      if (!response.ok || !data) {
        // Handle specific error types from backend
        if (response.status === 429 && data?.error === 'rate_limit') {
          const retryAfter = data.retryAfter || 30000;
          const retrySeconds = Math.ceil(retryAfter / 1000);
          throw new Error(`Rate limited. Please wait ${retrySeconds} seconds before trying again.`);
        } else if (data?.error === 'registration_failed') {
          throw new Error(data.userMessage || 'Registration failed. Please try again later.');
        } else if (data?.error === 'tunnel_failed') {
          throw new Error(data.userMessage || 'Tunnel setup failed. The agent may still be published.');
        }
        throw new Error(parseErrorMessage(data, 'Failed to configure remote access'));
      }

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
        statusMessage: 'Remote access enabled successfully.',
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
  }, [agentId]);

  const unpublishRemoteAccess = useCallback(async (): Promise<boolean> => {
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

    setState({
      status: 'running',
      progress: 0,
      statusMessage: 'Unpublishing agent...',
      error: null,
    });

    try {
      setState(prev => ({
        ...prev,
        progress: 50,
        statusMessage: 'Disabling remote access and cleaning up tunnels...',
      }));

      const response = await fetch(getApiUrl('/system/unpublish-agent'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      });

      const data = await readJsonSafe(response);
      if (!response.ok || !data) {
        throw new Error(parseErrorMessage(data, 'Failed to unpublish agent'));
      }

      const { success } = data as { success: boolean };
      if (!success) {
        throw new Error('Unpublish operation failed');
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
  }, [agentId]);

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
