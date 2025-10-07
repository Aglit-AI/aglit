import { useState } from 'react';

import api from './api';

interface ClaudeDesktopStatusResult {
  success: boolean;
  configured: boolean;
  available: boolean;
  reason?: string;
  serverName?: string;
  totalServers?: number;
  otherServers?: string[];
  error?: string;
}

interface ClaudeDesktopConfigureResult {
  success: boolean;
  message?: string;
  error?: string;
  serverName?: string;
  cleanedUpServers?: string[];
  restartAttempted?: boolean;
  restartSucceeded?: boolean;
  restartMethod?: string;
  restartError?: string;
}

interface ClaudeDesktopDisableResult {
  success: boolean;
  message?: string;
  error?: string;
  serverName?: string;
  restartAttempted?: boolean;
  restartSucceeded?: boolean;
  restartMethod?: string;
  restartError?: string;
}

export function useClaudeDesktop() {
  const [configStatus, setConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>(
    'idle'
  );
  const [claudeStatus, setClaudeStatus] = useState<ClaudeDesktopStatusResult | null>(null);

  const checkClaudeDesktopStatus = async (agentId: string): Promise<ClaudeDesktopStatusResult> => {
    try {
      const result = await api.call<ClaudeDesktopStatusResult>({
        method: 'GET',
        path: '/agents/:agentId/claude-status',
        params: { agentId },
      });
      setClaudeStatus(result);
      return result;
    } catch (error) {
      // Handle network errors gracefully
      const isNetworkError =
        error instanceof Error &&
        (error.message.includes('Failed to fetch') ||
          error.message.includes('ERR_INSUFFICIENT_RESOURCES'));

      if (isNetworkError) {
        console.warn(
          'Network error checking Claude Desktop status, will retry later:',
          error.message
        );
      } else {
        console.error('Failed to check Claude Desktop status:', error);
      }

      const errorResult: ClaudeDesktopStatusResult = {
        success: false,
        configured: false,
        available: false,
        reason: isNetworkError ? 'Network error, retrying...' : 'Failed to check status',
        error: error instanceof Error ? error.message : 'Unknown error',
      };
      setClaudeStatus(errorResult);
      return errorResult;
    }
  };

  const configureClaudeDesktop = async (
    agentId: string,
    autoRestart = true
  ): Promise<ClaudeDesktopConfigureResult> => {
    setConfigStatus('configuring');

    try {
      const result = await api.call<ClaudeDesktopConfigureResult>({
        method: 'POST',
        path: '/agents/:agentId/configure-claude',
        params: { agentId },
        body: { autoRestart },
      });

      if (result.success) {
        setConfigStatus('success');

        // Refresh status after successful configuration
        await checkClaudeDesktopStatus(agentId);

        // Set timeout based on restart status
        let timeout = 3000;
        if (result.cleanedUpServers && result.cleanedUpServers.length > 0) timeout = 5000;
        if (result.restartAttempted && result.restartSucceeded) timeout = 4000;
        else if (result.restartAttempted && !result.restartSucceeded) timeout = 6000;

        setTimeout(() => setConfigStatus('idle'), timeout);
      } else {
        setConfigStatus('error');
        setTimeout(() => setConfigStatus('idle'), 5000);
      }

      return result;
    } catch (error) {
      console.error('Failed to configure Claude Desktop:', error);
      setConfigStatus('error');
      setTimeout(() => setConfigStatus('idle'), 5000);

      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      };
    }
  };

  const disableClaudeDesktop = async (
    agentId: string,
    autoRestart = false
  ): Promise<ClaudeDesktopDisableResult> => {
    setConfigStatus('configuring');

    try {
      const result = await api.call<ClaudeDesktopDisableResult>({
        method: 'DELETE',
        path: '/agents/:agentId/configure-claude',
        params: { agentId },
        body: { autoRestart },
      });

      if (result.success) {
        setConfigStatus('success');

        // Refresh status after successful disable
        await checkClaudeDesktopStatus(agentId);

        setTimeout(() => setConfigStatus('idle'), 3000);
      } else {
        setConfigStatus('error');
        setTimeout(() => setConfigStatus('idle'), 5000);
      }

      return result;
    } catch (error) {
      console.error('Failed to disable Claude Desktop:', error);
      setConfigStatus('error');
      setTimeout(() => setConfigStatus('idle'), 5000);

      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      };
    }
  };

  const resetState = () => {
    setConfigStatus('idle');
    setClaudeStatus(null);
  };

  return {
    configStatus,
    claudeStatus,
    checkClaudeDesktopStatus,
    configureClaudeDesktop,
    disableClaudeDesktop,
    resetState,
  };
}
