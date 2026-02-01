import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';

import { typedApi } from '@/api/desktop-api';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import { fetchProviderSetupStatus } from '@/utils/setupChecks';
import { providerAuthDebugLog } from '@/utils/debugFlags';
import {
  buildProviderAuthSequence,
  isProviderAuthenticated,
  type ProviderAuthMode,
} from '@/utils/providerAuth';

type ProviderAuthStatus = 'idle' | 'launching' | 'waiting' | 'authenticated' | 'error';

interface ProviderAuthState {
  provider: Provider | null;
  mode: ProviderAuthMode;
  status: ProviderAuthStatus;
  error: string | null;
  terminalSessionId: string | null;
}

interface UseProviderAuthFlowOptions {
  enabled: boolean;
  onAuthenticated?: (provider: Provider) => void;
}

export function useProviderAuthFlow({ enabled, onAuthenticated }: UseProviderAuthFlowOptions) {
  const [authState, setAuthState] = useState<ProviderAuthState>({
    provider: null,
    mode: 'login',
    status: 'idle',
    error: null,
    terminalSessionId: null,
  });
  const isWindows = useMemo(() => {
    if (typeof navigator === 'undefined') {
      return false;
    }
    const platform = navigator.platform?.toLowerCase() ?? '';
    const userAgent = navigator.userAgent?.toLowerCase() ?? '';
    return platform.includes('win') || userAgent.includes('windows');
  }, []);
  const lineBreak = isWindows ? '\r\n' : '\n';
  const timeoutsRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const authSequenceSentRef = useRef(false);
  const authCallbackFiredRef = useRef(false);
  const reloginAwaitingLogoutRef = useRef(false);
  const authStartedAtRef = useRef<number | null>(null);
  const sawOauthPromptRef = useRef(false);

  const clearTimeouts = useCallback(() => {
    timeoutsRef.current.forEach(timerId => clearTimeout(timerId));
    timeoutsRef.current = [];
  }, []);

  const reset = useCallback(() => {
    clearTimeouts();
    authSequenceSentRef.current = false;
    authCallbackFiredRef.current = false;
    reloginAwaitingLogoutRef.current = false;
    authStartedAtRef.current = null;
    sawOauthPromptRef.current = false;
    setAuthState({
      provider: null,
      mode: 'login',
      status: 'idle',
      error: null,
      terminalSessionId: null,
    });
  }, [clearTimeouts]);

  const terminalState = useStandaloneTerminalStream({
    windowId: enabled ? authState.terminalSessionId : null,
    enabled: enabled && Boolean(authState.terminalSessionId),
  });

  useEffect(() => {
    if (!terminalState.lastChunk || terminalState.lastChunkRevision === 0) {
      return;
    }
    const chunk = terminalState.lastChunk.toLowerCase();
    if (
      chunk.includes('http://') ||
      chunk.includes('https://') ||
      chunk.includes('open your browser') ||
      chunk.includes('open the browser') ||
      chunk.includes('authorize')
    ) {
      sawOauthPromptRef.current = true;
      providerAuthDebugLog(() => [
        '[ProviderAuth] OAuth prompt detected from terminal output',
        { provider: authState.provider, mode: authState.mode },
      ]);
    }
  }, [
    authState.mode,
    authState.provider,
    terminalState.lastChunk,
    terminalState.lastChunkRevision,
  ]);

  const launch = useCallback(
    async (provider: Provider, mode: ProviderAuthMode) => {
      clearTimeouts();
      authSequenceSentRef.current = false;
      authCallbackFiredRef.current = false;
      reloginAwaitingLogoutRef.current = mode === 'relogin';
      authStartedAtRef.current = Date.now();
      sawOauthPromptRef.current = false;
      setAuthState({
        provider,
        mode,
        status: 'launching',
        error: null,
        terminalSessionId: null,
      });
      providerAuthDebugLog('[ProviderAuth] Launching provider auth', { provider, mode });

      if (mode === 'login') {
        try {
          const status = await fetchProviderSetupStatus();
          const alreadyAuthenticated = isProviderAuthenticated(provider, status.cliStatus);
          if (alreadyAuthenticated) {
            setAuthState({
              provider,
              mode,
              status: 'authenticated',
              error: null,
              terminalSessionId: null,
            });
            if (onAuthenticated) {
              onAuthenticated(provider);
            }
            authCallbackFiredRef.current = true;
            providerAuthDebugLog('[ProviderAuth] Provider already authenticated', {
              provider,
              mode,
              cliStatus: status.cliStatus,
            });
            return;
          }
        } catch {
          // Fall through to launch auth terminal
        }
      }

      try {
        const response = await typedApi.post(
          '/system/setup/providers/{providerId}/login-terminal',
          {},
          { params: { providerId: provider } }
        );

        const data = response?.data;
        if (!response?.success || !data) {
          throw new Error(
            response?.error || `Unable to launch the ${provider} login. Try again in a moment.`
          );
        }

        setAuthState(prev => ({
          ...prev,
          status: 'waiting',
          terminalSessionId: data.windowId ?? data.sessionId ?? '',
        }));
        providerAuthDebugLog('[ProviderAuth] Login terminal launched', {
          provider,
          mode,
          terminalSessionId: data.windowId ?? data.sessionId ?? '',
        });
      } catch (error) {
        setAuthState(prev => ({
          ...prev,
          status: 'error',
          error: error instanceof Error ? error.message : 'Failed to start provider login.',
        }));
        providerAuthDebugLog('[ProviderAuth] Login terminal launch failed', {
          provider,
          mode,
          error,
        });
      }
    },
    [clearTimeouts, onAuthenticated]
  );

  useEffect(() => {
    if (!enabled || !authState.provider || !authState.terminalSessionId) {
      return;
    }
    if (authSequenceSentRef.current) {
      return;
    }

    authSequenceSentRef.current = true;
    const commands = buildProviderAuthSequence(authState.provider, authState.mode);
    const baseDelay = terminalState.lastChunkRevision > 0 ? 800 : 2000;
    const stepDelay = authState.mode === 'relogin' ? 1400 : 900;

    commands.forEach((command, index) => {
      const timer = setTimeout(
        () => {
          if (!enabled) {
            return;
          }
          const payload = command ? `${command}${lineBreak}` : lineBreak;
          providerAuthDebugLog('[ProviderAuth] Sending auth command', {
            provider: authState.provider,
            mode: authState.mode,
            command: command || '<enter>',
          });
          terminalState.sendInput(payload);
        },
        baseDelay + index * stepDelay
      );
      timeoutsRef.current.push(timer);
    });

    const finalKickDelay = baseDelay + commands.length * stepDelay + 800;
    const finalKickTimer = setTimeout(() => {
      if (!enabled) {
        return;
      }
      providerAuthDebugLog('[ProviderAuth] Sending final auth kick', {
        provider: authState.provider,
        mode: authState.mode,
      });
      terminalState.sendInput(lineBreak);
    }, finalKickDelay);
    timeoutsRef.current.push(finalKickTimer);

    return () => {
      clearTimeouts();
    };
  }, [
    authState.mode,
    authState.provider,
    authState.terminalSessionId,
    clearTimeouts,
    enabled,
    terminalState,
  ]);

  useEffect(() => {
    const provider = authState.provider;
    if (!enabled || !provider || authState.status === 'authenticated') {
      return;
    }

    let cancelled = false;
    const checkAuth = async () => {
      try {
        const reloginStart = authStartedAtRef.current;
        if (authState.mode === 'relogin' && reloginStart && Date.now() - reloginStart < 4000) {
          return;
        }
        const status = await fetchProviderSetupStatus();
        const authenticated = isProviderAuthenticated(provider, status.cliStatus);
        providerAuthDebugLog('[ProviderAuth] Auth poll', {
          provider,
          mode: authState.mode,
          authenticated,
          cliStatus: status.cliStatus,
        });
        if (authState.mode === 'relogin') {
          if (!authenticated) {
            reloginAwaitingLogoutRef.current = false;
            return;
          }
          const reloginElapsed = reloginStart ? Date.now() - reloginStart : 0;
          const allowOauthFallback =
            reloginAwaitingLogoutRef.current && sawOauthPromptRef.current && reloginElapsed > 12000;
          if (allowOauthFallback) {
            reloginAwaitingLogoutRef.current = false;
            providerAuthDebugLog('[ProviderAuth] OAuth prompt fallback enabled', {
              provider,
              reloginElapsed,
            });
          } else if (reloginAwaitingLogoutRef.current) {
            return;
          }
        }
        if (!authenticated || cancelled) {
          return;
        }
        setAuthState(prev => ({ ...prev, status: 'authenticated', error: null }));
        if (!authCallbackFiredRef.current && onAuthenticated) {
          authCallbackFiredRef.current = true;
          onAuthenticated(provider);
        }
      } catch {
        // Ignore auth polling failures
      }
    };

    void checkAuth();
    const interval = setInterval(checkAuth, 2500);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [authState.provider, authState.status, enabled, onAuthenticated]);

  return {
    provider: authState.provider,
    mode: authState.mode,
    status: authState.status,
    error: authState.error,
    terminalState,
    launch,
    reset,
  };
}
