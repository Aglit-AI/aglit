import { useCallback, useState } from 'react';

import { getApiUrl } from '../config/api';

type SetupStatus = 'idle' | 'running' | 'success' | 'error';

export interface RemoteAccessResult {
  subdomain: string;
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
        progress: 20,
        statusMessage: 'Generating RSA-4096 keypair...',
      }));

      const keypairResponse = await fetch(getApiUrl('/api/rsa/generate-keypair'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      });
      const keypairData = await readJsonSafe(keypairResponse);
      if (!keypairResponse.ok || !keypairData) {
        throw new Error(parseErrorMessage(keypairData, 'Failed to generate RSA keypair'));
      }

      const { success: keypairSuccess, publicKey, subdomain } = keypairData as {
        success?: boolean;
        publicKey?: string;
        subdomain?: string;
      };

      if (!keypairSuccess || !publicKey || !subdomain) {
        throw new Error(parseErrorMessage(keypairData, 'Failed to generate RSA keypair'));
      }

      setState(prev => ({
        ...prev,
        progress: 40,
        statusMessage: 'Setting up secure tunnel...',
      }));

      const tunnelResponse = await fetch(getApiUrl('/api/tunnel/setup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, subdomain }),
      });
      const tunnelData = await readJsonSafe(tunnelResponse);
      if (!tunnelResponse.ok || !tunnelData) {
        throw new Error(parseErrorMessage(tunnelData, 'Failed to setup tunnel'));
      }

      const { success: tunnelSuccess, tunnel } = tunnelData as {
        success?: boolean;
        tunnel?: RemoteAccessResult['tunnel'];
      };

      if (!tunnelSuccess || !tunnel) {
        throw new Error(parseErrorMessage(tunnelData, 'Failed to setup tunnel'));
      }

      setState(prev => ({
        ...prev,
        statusMessage: `Provisioning Cloudflare tunnel at ${tunnel.url}...`,
      }));

      setState(prev => ({
        ...prev,
        progress: 60,
        statusMessage: 'Verifying domain ownership...',
      }));

      const verifyResponse = await fetch(getApiUrl('/api/domain/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, publicKey }),
      });
      const verifyData = await readJsonSafe(verifyResponse);
      if (!verifyResponse.ok || !verifyData) {
        throw new Error(parseErrorMessage(verifyData, 'Domain verification failed'));
      }

      const { success: verificationSuccess } = verifyData as { success?: boolean };
      if (!verificationSuccess) {
        throw new Error(parseErrorMessage(verifyData, 'Domain verification failed'));
      }

      setState(prev => ({
        ...prev,
        statusMessage: 'Domain verified. Finalizing remote access...',
      }));

      setState(prev => ({
        ...prev,
        progress: 80,
        statusMessage: 'Enabling remote access...',
      }));

      const enableResponse = await fetch(getApiUrl('/api/agents/remote/enable'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      });
      const enableData = await readJsonSafe(enableResponse);
      if (!enableResponse.ok || !enableData) {
        throw new Error(parseErrorMessage(enableData, 'Failed to enable remote access'));
      }

      const { success: enableSuccess } = enableData as { success?: boolean };
      if (!enableSuccess) {
        throw new Error(parseErrorMessage(enableData, 'Failed to enable remote access'));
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

  return {
    setupRemoteAccess,
    reset,
    status: state.status,
    progress: state.progress,
    statusMessage: state.statusMessage,
    error: state.error,
  };
}
