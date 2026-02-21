import { useCallback, useEffect, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';

import { typedApi } from '@/api/desktop-api';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import { useToastStore } from '@/hooks/useToast';
import { fetchProviderSetupStatus } from '@/utils/setupChecks';
import { providerAuthDebugLog } from '@/utils/debugFlags';
import {
  isClaudeGoogleLoginPrompt,
  isClaudeLoginChoicePrompt,
  normalizeProviderAuthTerminalChunk,
} from './providerAuthTerminalPrompts';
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
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const lineBreak = isWindows ? '\r\n' : '\r';
  const claudeLineBreak = '\r';
  const timeoutsRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const authSequenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const authSequenceDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const authSequenceSentRef = useRef(false);
  const authCallbackFiredRef = useRef(false);
  const reloginAwaitingLogoutRef = useRef(false);
  const authStartedAtRef = useRef<number | null>(null);
  const firstOutputAtRef = useRef<number | null>(null);
  const sawOauthPromptRef = useRef(false);
  const claudeSafetyPromptHandledRef = useRef(false);
  const claudeEnterPromptHandledRef = useRef(false);
  const claudeThemePromptHandledRef = useRef(false);
  const claudeLoginCommandSentRef = useRef(false);
  const claudeReadyForLoginRef = useRef(false);
  const claudeLoginChoiceConfirmedRef = useRef(false);
  const claudeGoogleLoginPromptHandledRef = useRef(false);
  const authDialogConfirmedRef = useRef(false);
  const skipAuthSequenceRef = useRef(false);
  const launchToastShownRef = useRef(false);
  const { addToast } = useToastStore();

  const clearAuthSequenceTimer = useCallback(() => {
    if (authSequenceTimerRef.current) {
      clearTimeout(authSequenceTimerRef.current);
      authSequenceTimerRef.current = null;
    }
    if (authSequenceDelayTimerRef.current) {
      clearTimeout(authSequenceDelayTimerRef.current);
      authSequenceDelayTimerRef.current = null;
    }
  }, []);

  const clearTimeouts = useCallback(() => {
    timeoutsRef.current.forEach(timerId => clearTimeout(timerId));
    timeoutsRef.current = [];
    clearAuthSequenceTimer();
  }, [clearAuthSequenceTimer]);

  const reset = useCallback(() => {
    clearTimeouts();
    authSequenceSentRef.current = false;
    authCallbackFiredRef.current = false;
    reloginAwaitingLogoutRef.current = false;
    authStartedAtRef.current = null;
    firstOutputAtRef.current = null;
    sawOauthPromptRef.current = false;
    claudeSafetyPromptHandledRef.current = false;
    claudeEnterPromptHandledRef.current = false;
    claudeThemePromptHandledRef.current = false;
    claudeLoginCommandSentRef.current = false;
    claudeReadyForLoginRef.current = false;
    claudeLoginChoiceConfirmedRef.current = false;
    claudeGoogleLoginPromptHandledRef.current = false;
    authDialogConfirmedRef.current = false;
    skipAuthSequenceRef.current = false;
    launchToastShownRef.current = false;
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
    if (!firstOutputAtRef.current) {
      firstOutputAtRef.current = Date.now();
    }
    const { normalized, chunk, compactChunk } = normalizeProviderAuthTerminalChunk(
      terminalState.lastChunk
    );
    console.info(
      `[ProviderAuth] Terminal output ${JSON.stringify({
        provider: authState.provider,
        mode: authState.mode,
        preview: normalized.slice(0, 400),
      })}`
    );
    if (
      chunk.includes('http://') ||
      chunk.includes('https://') ||
      chunk.includes('open your browser') ||
      chunk.includes('open the browser') ||
      chunk.includes('opening browser to sign in') ||
      chunk.includes('navigate to this url') ||
      chunk.includes('authorize')
    ) {
      sawOauthPromptRef.current = true;
      providerAuthDebugLog(() => [
        '[ProviderAuth] OAuth prompt detected from terminal output',
        { provider: authState.provider, mode: authState.mode },
      ]);
    }

    if (
      authState.provider === 'gemini' &&
      (chunk.includes('do you want to continue') ||
        chunk.includes('opening authentication page in your browser'))
    ) {
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(lineBreak);
        providerAuthDebugLog(() => [
          '[ProviderAuth] Confirmed Gemini browser launch prompt',
          { mode: authState.mode },
        ]);
      }, 200);
    }

    if (authState.provider === 'claude') {
      if (
        chunk.includes('press enter') ||
        chunk.includes('press return') ||
        chunk.includes('hit enter') ||
        chunk.includes('continue') ||
        chunk.includes('ready') ||
        chunk.includes('type /login') ||
        chunk.includes('run /login') ||
        chunk.includes('use /login') ||
        chunk.includes('log in') ||
        chunk.includes('login to continue') ||
        chunk.includes('claude>')
      ) {
        claudeReadyForLoginRef.current = true;
      }
    }

    if (
      authState.provider === 'claude' &&
      !claudeThemePromptHandledRef.current &&
      (chunk.includes('dark mode') ||
        chunk.includes('light mode') ||
        chunk.includes('colorblind') ||
        chunk.includes('syntax highlighting available only in native build') ||
        compactChunk.includes('choosethetextstylethatlooksbestwithyourterminal') ||
        compactChunk.includes('syntaxhighlightingavailableonlyinnativebuild') ||
        compactChunk.includes('welcometoclaudecode'))
    ) {
      claudeThemePromptHandledRef.current = true;
      // Newer Claude CLI can block at first-run appearance prompts before /login is accepted.
      // Confirm defaults, then trigger /login explicitly.
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        setTimeout(() => {
          if (!enabled) {
            return;
          }
          claudeLoginCommandSentRef.current = false;
          claudeReadyForLoginRef.current = true;
          terminalState.sendInput(`/login${claudeLineBreak}`);
          providerAuthDebugLog(() => [
            '[ProviderAuth] Handled Claude first-run theme prompt and sent /login',
            { mode: authState.mode },
          ]);
        }, 700);
      }, 250);
    }

    if (
      authState.provider === 'claude' &&
      !claudeSafetyPromptHandledRef.current &&
      (chunk.includes('quick safety check') || chunk.includes('is this a project you created'))
    ) {
      claudeSafetyPromptHandledRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput('y');
        setTimeout(() => {
          if (!enabled) {
            return;
          }
          terminalState.sendInput(claudeLineBreak);
        }, 200);
        console.info('[ProviderAuth] Auto-confirmed Claude safety prompt');
        if (!claudeLoginCommandSentRef.current) {
          setTimeout(() => {
            if (!enabled || claudeLoginCommandSentRef.current) {
              return;
            }
            claudeLoginCommandSentRef.current = true;
            terminalState.sendInput(`/login${claudeLineBreak}`);
            setTimeout(() => {
              if (!enabled) {
                return;
              }
              terminalState.sendInput(claudeLineBreak);
            }, 400);
            console.warn('[ProviderAuth] Sent /login after Claude safety prompt');
          }, 1200);
        }
      }, 300);
    }

    if (
      authState.provider === 'claude' &&
      !claudeEnterPromptHandledRef.current &&
      (chunk.includes('press enter') ||
        chunk.includes('press return') ||
        chunk.includes('hit enter') ||
        chunk.includes('continue to proceed'))
    ) {
      claudeEnterPromptHandledRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        console.info('[ProviderAuth] Confirmed Claude prompt with Enter');
      }, 200);
    }

    if (
      authState.provider === 'claude' &&
      !claudeLoginChoiceConfirmedRef.current &&
      isClaudeLoginChoicePrompt(chunk, compactChunk)
    ) {
      claudeLoginChoiceConfirmedRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        console.warn('[ProviderAuth] Confirmed Claude login choice with Enter');
      }, 400);
    }

    if (
      authState.provider === 'claude' &&
      !claudeGoogleLoginPromptHandledRef.current &&
      isClaudeGoogleLoginPrompt(chunk, compactChunk)
    ) {
      claudeGoogleLoginPromptHandledRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        console.warn('[ProviderAuth] Confirmed Claude Google login option with Enter');
      }, 300);
    }

    if (
      authState.provider === 'claude' &&
      !claudeLoginCommandSentRef.current &&
      claudeReadyForLoginRef.current
    ) {
      claudeLoginCommandSentRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(`/login${claudeLineBreak}`);
        console.info('[ProviderAuth] Sent /login after Claude prompt');
      }, 300);
    }

    if (
      authState.provider &&
      (authState.provider === 'gemini' || authState.provider === 'qwen') &&
      !authDialogConfirmedRef.current
    ) {
      const authDialogHints = [
        'how would you like to authenticate',
        'get started',
        'use enter',
        'use enter to set auth',
        'login with google',
        'qwen oauth',
      ];
      if (authDialogHints.some(hint => chunk.includes(hint))) {
        authDialogConfirmedRef.current = true;
        providerAuthDebugLog(() => [
          '[ProviderAuth] Auto-confirming auth dialog selection',
          { provider: authState.provider, mode: authState.mode },
        ]);
        setTimeout(() => {
          if (!enabled) {
            return;
          }
          terminalState.sendInput(lineBreak);
        }, 300);
      }
    }
  }, [
    authState.mode,
    authState.provider,
    enabled,
    lineBreak,
    terminalState.lastChunk,
    terminalState.lastChunkRevision,
    terminalState.sendInput,
  ]);

  const launch = useCallback(
    async (provider: Provider, mode: ProviderAuthMode) => {
      clearTimeouts();
      console.info('[ProviderAuth] Launch requested', { provider, mode });
      if (window.electronAPI?.focusApp) {
        void window.electronAPI.focusApp().catch(() => {});
      }
      authSequenceSentRef.current = false;
      authCallbackFiredRef.current = false;
      // Only Codex has an explicit logout+login sequence; other providers re-auth in-place.
      reloginAwaitingLogoutRef.current = mode === 'relogin' && provider === 'codex';
      authStartedAtRef.current = Date.now();
      sawOauthPromptRef.current = false;
      authDialogConfirmedRef.current = false;
      skipAuthSequenceRef.current = provider === 'codex';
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
          { mode },
          { params: { providerId: provider } }
        );

        const data = response?.data;
        if (!response?.success || !data) {
          console.warn('[ProviderAuth] Login terminal launch failed', {
            provider,
            mode,
            error: response?.error ?? 'Missing response data',
          });
          throw new Error(
            response?.error || `Unable to launch the ${provider} login. Try again in a moment.`
          );
        }

        console.info('[ProviderAuth] Login terminal launched', {
          provider,
          mode,
          windowId: data.windowId ?? null,
          sessionId: data.sessionId ?? null,
          streamId: data.streamId ?? null,
        });
        setAuthState(prev => ({
          ...prev,
          status: 'waiting',
          terminalSessionId: data.windowId ?? data.sessionId ?? '',
        }));
        if (window.electronAPI?.focusApp) {
          void window.electronAPI.focusApp().catch(() => {});
        }
        providerAuthDebugLog('[ProviderAuth] Login terminal launched', {
          provider,
          mode,
          terminalSessionId: data.windowId ?? data.sessionId ?? '',
        });
        if (!launchToastShownRef.current) {
          launchToastShownRef.current = true;
          const providerLabel = provider.charAt(0).toUpperCase() + provider.slice(1);
          addToast(`Opening ${providerLabel} login… this can take a few seconds.`, 'info', 6000);
        }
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

  const sendAuthSequence = useCallback(
    (reason: 'output' | 'timeout') => {
      if (!enabled || !authState.provider || !authState.terminalSessionId) {
        return;
      }
      if (authSequenceSentRef.current) {
        return;
      }
      authSequenceSentRef.current = true;
      clearAuthSequenceTimer();

      if (skipAuthSequenceRef.current) {
        providerAuthDebugLog('[ProviderAuth] Skipping auth command sequence', {
          provider: authState.provider,
          mode: authState.mode,
          reason,
        });
        return;
      }

      const commands = buildProviderAuthSequence(authState.provider, authState.mode);
      console.info(
        `[ProviderAuth] Sending auth sequence ${JSON.stringify({
          provider: authState.provider,
          mode: authState.mode,
          reason,
          commandCount: commands.length,
          lineBreak: isWindows ? '\\r\\n' : '\\n',
        })}`
      );
      const slowerProvider = authState.provider === 'gemini' || authState.provider === 'claude';
      if (
        reason === 'output' &&
        slowerProvider &&
        firstOutputAtRef.current &&
        !authSequenceDelayTimerRef.current
      ) {
        const elapsed = Date.now() - firstOutputAtRef.current;
        const delayTarget = 2000;
        if (elapsed < delayTarget) {
          authSequenceDelayTimerRef.current = setTimeout(() => {
            authSequenceDelayTimerRef.current = null;
            sendAuthSequence('output');
          }, delayTarget - elapsed);
          return;
        }
      }

      const baseDelay = reason === 'output' ? 200 : slowerProvider ? 1200 : 700;
      const stepDelay =
        authState.provider === 'claude'
          ? 400
          : authState.mode === 'relogin'
            ? 900
            : slowerProvider
              ? 900
              : 650;

      commands.forEach((command, index) => {
        const timer = setTimeout(
          () => {
            if (!enabled) {
              return;
            }
            const effectiveLineBreak =
              authState.provider === 'claude' ? claudeLineBreak : lineBreak;
            const payload = command ? `${command}${effectiveLineBreak}` : effectiveLineBreak;
            console.info(
              `[ProviderAuth] Sending auth input ${JSON.stringify({
                provider: authState.provider,
                mode: authState.mode,
                command: command || '<enter>',
                lineBreak: authState.provider === 'claude' ? '\\r' : isWindows ? '\\r\\n' : '\\n',
              })}`
            );
            providerAuthDebugLog('[ProviderAuth] Sending auth command', {
              provider: authState.provider,
              mode: authState.mode,
              command: command || '<enter>',
              reason,
            });
            terminalState.sendInput(payload);
          },
          baseDelay + index * stepDelay
        );
        timeoutsRef.current.push(timer);
      });

      if (authState.provider === 'claude') {
        const fallbackTimer = setTimeout(() => {
          if (!enabled || claudeLoginCommandSentRef.current || claudeReadyForLoginRef.current) {
            return;
          }
          claudeLoginCommandSentRef.current = true;
          terminalState.sendInput(`/login${claudeLineBreak}`);
          setTimeout(() => {
            if (!enabled) {
              return;
            }
            terminalState.sendInput(claudeLineBreak);
          }, 400);
          console.warn('[ProviderAuth] Sent /login fallback after Claude priming');
        }, 4500);
        timeoutsRef.current.push(fallbackTimer);
      }

      const finalKickDelay = baseDelay + commands.length * stepDelay + 600;
      const finalKickTimer = setTimeout(() => {
        if (!enabled) {
          return;
        }
        providerAuthDebugLog('[ProviderAuth] Sending final auth kick', {
          provider: authState.provider,
          mode: authState.mode,
          reason,
        });
        terminalState.sendInput(authState.provider === 'claude' ? claudeLineBreak : lineBreak);
      }, finalKickDelay);
      timeoutsRef.current.push(finalKickTimer);
    },
    [
      authState.mode,
      authState.provider,
      authState.terminalSessionId,
      clearAuthSequenceTimer,
      enabled,
      lineBreak,
      terminalState.sendInput,
    ]
  );

  useEffect(() => {
    if (!enabled || !authState.provider || !authState.terminalSessionId) {
      clearAuthSequenceTimer();
      return;
    }
    if (authSequenceSentRef.current) {
      clearAuthSequenceTimer();
      return;
    }

    if (terminalState.lastChunkRevision > 0) {
      sendAuthSequence('output');
      return;
    }

    if (!authSequenceTimerRef.current) {
      const slowerProvider = authState.provider === 'gemini' || authState.provider === 'claude';
      const fallbackDelay = slowerProvider ? 6000 : 2500;
      authSequenceTimerRef.current = setTimeout(() => {
        authSequenceTimerRef.current = null;
        sendAuthSequence('timeout');
      }, fallbackDelay);
    }

    return () => {
      if (!enabled) {
        clearAuthSequenceTimer();
      }
    };
  }, [
    authState.provider,
    authState.terminalSessionId,
    clearAuthSequenceTimer,
    enabled,
    sendAuthSequence,
    terminalState.lastChunkRevision,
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
          const reloginElapsed = reloginStart ? Date.now() - reloginStart : 0;
          const providerNeedsPromptConfirmation =
            provider === 'gemini' || provider === 'qwen' || provider === 'claude';

          if (!authenticated) {
            reloginAwaitingLogoutRef.current = false;
            return;
          }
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

          // For providers that re-authenticate in-place (no explicit logout),
          // wait for an auth prompt signal or a bounded timeout to avoid infinite "waiting".
          if (providerNeedsPromptConfirmation && !sawOauthPromptRef.current) {
            const reloginTimeoutMs = 20000;
            if (reloginElapsed < reloginTimeoutMs) {
              return;
            }
            providerAuthDebugLog('[ProviderAuth] Relogin prompt timeout fallback enabled', {
              provider,
              reloginElapsed,
              reloginTimeoutMs,
            });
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
