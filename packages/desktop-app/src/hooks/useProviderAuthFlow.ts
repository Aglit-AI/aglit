/* eslint-disable max-lines */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';

import { typedApi } from '@/api/desktop-api';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import { useToastStore } from '@/hooks/useToast';
import { fetchProviderSetupStatus } from '@/utils/setupChecks';
import { providerAuthDebugLog } from '@/utils/debugFlags';
import {
  extractCopilotDeviceCode,
  extractCopilotVerificationUrl,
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

interface ProviderOauthCanaryResponse {
  success?: boolean;
  error?: string;
  data?: {
    ok?: boolean;
    provider?: string;
    errorType?: string;
    message?: string;
    detail?: string;
    verificationUrl?: string;
    exitCode?: number | null;
    signal?: string | null;
  };
}

const GEMINI_ACCOUNT_VERIFICATION_HELP_URL = 'https://support.google.com/accounts?p=al_alert';

const extractGeminiVerificationUrlFromPrompt = (promptChunk: string): string | null => {
  if (!promptChunk) {
    return null;
  }

  const signinMatch = promptChunk.match(
    /https:\/\/accounts\.google\.com\/signin\/continue[^\s)]*/i
  );
  if (signinMatch?.[0]) {
    return signinMatch[0].trim();
  }

  const helpMatch = promptChunk.match(/https:\/\/support\.google\.com\/accounts\?p=al_alert/i);
  if (helpMatch?.[0]) {
    return helpMatch[0].trim();
  }

  return null;
};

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
  const terminalPromptBufferRef = useRef('');
  const terminalPromptRawBufferRef = useRef('');
  const sawOauthPromptRef = useRef(false);
  const claudeSafetyPromptHandledRef = useRef(false);
  const claudeEnterPromptHandledRef = useRef(false);
  const claudeThemePromptHandledRef = useRef(false);
  const claudeLoginCommandAttemptsRef = useRef(0);
  const claudeLoginCommandAttemptedAtRef = useRef<number | null>(null);
  const claudeReadyForLoginRef = useRef(false);
  const claudeLoginChoiceConfirmedRef = useRef(false);
  const claudeGoogleLoginPromptHandledRef = useRef(false);
  const claudeRescueAttemptedRef = useRef(false);
  const authDialogConfirmedRef = useRef(false);
  const geminiBrowserLaunchPromptHandledRef = useRef(false);
  const geminiVerificationPromptDetectedRef = useRef(false);
  const geminiVerificationPromptHandledRef = useRef(false);
  const geminiVerificationNoticeShownRef = useRef(false);
  const skipAuthSequenceRef = useRef(false);
  const launchToastShownRef = useRef(false);
  const authCanaryInFlightRef = useRef(false);
  const authCanaryPassedRef = useRef(false);
  const authCanaryFailedRef = useRef(false);
  const geminiVerificationUrlOpenedRef = useRef(false);
  const onAuthenticatedRef = useRef<((provider: Provider) => void) | undefined>(onAuthenticated);
  const [waitingHint, setWaitingHint] = useState<string | null>(null);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null);
  const { addToast } = useToastStore();

  useEffect(() => {
    onAuthenticatedRef.current = onAuthenticated;
  }, [onAuthenticated]);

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
    terminalPromptBufferRef.current = '';
    terminalPromptRawBufferRef.current = '';
    sawOauthPromptRef.current = false;
    claudeSafetyPromptHandledRef.current = false;
    claudeEnterPromptHandledRef.current = false;
    claudeThemePromptHandledRef.current = false;
    claudeLoginCommandAttemptsRef.current = 0;
    claudeLoginCommandAttemptedAtRef.current = null;
    claudeReadyForLoginRef.current = false;
    claudeLoginChoiceConfirmedRef.current = false;
    claudeGoogleLoginPromptHandledRef.current = false;
    claudeRescueAttemptedRef.current = false;
    authDialogConfirmedRef.current = false;
    geminiBrowserLaunchPromptHandledRef.current = false;
    geminiVerificationPromptDetectedRef.current = false;
    geminiVerificationPromptHandledRef.current = false;
    geminiVerificationNoticeShownRef.current = false;
    skipAuthSequenceRef.current = false;
    launchToastShownRef.current = false;
    authCanaryInFlightRef.current = false;
    authCanaryPassedRef.current = false;
    authCanaryFailedRef.current = false;
    geminiVerificationUrlOpenedRef.current = false;
    setWaitingHint(null);
    setDeviceCode(null);
    setVerificationUrl(null);
    setAuthState({
      provider: null,
      mode: 'login',
      status: 'idle',
      error: null,
      terminalSessionId: null,
    });
  }, [clearTimeouts]);

  useEffect(() => {
    if (!enabled || authState.status !== 'waiting' || !authState.provider) {
      setWaitingHint(null);
      return;
    }

    setWaitingHint(null);
    const providerLabel =
      authState.provider === 'gemini'
        ? 'Google'
        : authState.provider === 'claude'
          ? 'Claude'
          : authState.provider === 'codex'
            ? 'OpenAI'
            : authState.provider === 'qwen'
              ? 'Qwen'
              : authState.provider === 'grok'
                ? 'Grok'
                : authState.provider === 'copilot'
                  ? 'GitHub Copilot'
                  : 'your provider';
    const timer = setTimeout(() => {
      setWaitingHint(
        `Still waiting for ${providerLabel} OAuth completion. Check your browser and finish any remaining verification steps.`
      );
    }, 10_000);

    return () => clearTimeout(timer);
  }, [authState.provider, authState.status, enabled]);

  const terminalState = useStandaloneTerminalStream({
    windowId: enabled ? authState.terminalSessionId : null,
    enabled: enabled && Boolean(authState.terminalSessionId),
  });

  const maybeSendClaudeLoginCommand = useCallback(
    (reason: string): boolean => {
      if (!enabled) {
        return false;
      }
      if (sawOauthPromptRef.current) {
        return false;
      }
      if (claudeLoginChoiceConfirmedRef.current || claudeGoogleLoginPromptHandledRef.current) {
        return false;
      }
      const now = Date.now();
      if (
        claudeLoginCommandAttemptedAtRef.current &&
        now - claudeLoginCommandAttemptedAtRef.current < 2200
      ) {
        return false;
      }

      claudeLoginCommandAttemptsRef.current += 1;
      claudeLoginCommandAttemptedAtRef.current = now;
      claudeReadyForLoginRef.current = false;
      terminalState.sendInput(`/login${claudeLineBreak}`);
      providerAuthDebugLog(() => [
        '[ProviderAuth] Sent /login command',
        { mode: authState.mode, reason, attempts: claudeLoginCommandAttemptsRef.current },
      ]);
      return true;
    },
    [authState.mode, enabled, terminalState.sendInput]
  );

  const runProviderOauthCanary = useCallback(
    async (
      provider: Provider
    ): Promise<{
      ok: boolean;
      errorMessage: string | null;
      verificationUrl: string | null;
      errorType: string | null;
    }> => {
      if (provider !== 'gemini') {
        return { ok: true, errorMessage: null, verificationUrl: null, errorType: null };
      }

      try {
        const response = await typedApi.call<ProviderOauthCanaryResponse>({
          method: 'POST',
          path: `/system/setup/providers/${provider}/oauth-canary`,
          body: { prompt: 'hi' },
        });
        const canaryData = response?.data;
        if (response?.success && canaryData?.ok) {
          providerAuthDebugLog('[ProviderAuth] Gemini OAuth canary passed', {
            provider,
          });
          return { ok: true, errorMessage: null, verificationUrl: null, errorType: null };
        }

        const errorMessage =
          canaryData?.message ||
          response?.error ||
          'Signed in, but Gemini failed a quick verification prompt. Try switching accounts and retry.';
        const verificationUrl = canaryData?.verificationUrl?.trim() || null;
        const errorType =
          typeof canaryData?.errorType === 'string' && canaryData.errorType.trim().length > 0
            ? canaryData.errorType.trim()
            : null;
        providerAuthDebugLog('[ProviderAuth] Gemini OAuth canary failed', {
          provider,
          errorType,
          message: errorMessage,
          detail: canaryData?.detail,
          verificationUrl,
        });
        return { ok: false, errorMessage, verificationUrl, errorType };
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Signed in, but Gemini verification failed unexpectedly. Please retry.';
        providerAuthDebugLog('[ProviderAuth] Gemini OAuth canary request failed', {
          provider,
          error,
        });
        return { ok: false, errorMessage, verificationUrl: null, errorType: null };
      }
    },
    []
  );

  useEffect(() => {
    if (!terminalState.lastChunk || terminalState.lastChunkRevision === 0) {
      return;
    }
    if (!firstOutputAtRef.current) {
      firstOutputAtRef.current = Date.now();
    }
    const { normalized, chunk } = normalizeProviderAuthTerminalChunk(terminalState.lastChunk);
    const promptBuffer = `${terminalPromptBufferRef.current} ${chunk}`.trim();
    terminalPromptBufferRef.current =
      promptBuffer.length > 5000 ? promptBuffer.slice(promptBuffer.length - 5000) : promptBuffer;
    const promptRawBuffer = `${terminalPromptRawBufferRef.current} ${normalized}`.trim();
    terminalPromptRawBufferRef.current =
      promptRawBuffer.length > 5000
        ? promptRawBuffer.slice(promptRawBuffer.length - 5000)
        : promptRawBuffer;
    const promptChunk = terminalPromptBufferRef.current;
    const promptRawChunk = terminalPromptRawBufferRef.current;
    const promptCompactChunk = promptChunk.replace(/\s+/g, '');
    console.info(
      `[ProviderAuth] Terminal output ${JSON.stringify({
        provider: authState.provider,
        mode: authState.mode,
        preview: normalized.slice(0, 400),
      })}`
    );
    if (
      promptChunk.includes('http://') ||
      promptChunk.includes('https://') ||
      promptChunk.includes('open your browser') ||
      promptChunk.includes('open the browser') ||
      promptChunk.includes('opening browser to sign in') ||
      promptChunk.includes('navigate to this url') ||
      promptChunk.includes('authorize')
    ) {
      sawOauthPromptRef.current = true;
      claudeReadyForLoginRef.current = false;
      providerAuthDebugLog(() => [
        '[ProviderAuth] OAuth prompt detected from terminal output',
        { provider: authState.provider, mode: authState.mode },
      ]);
    }

    if (authState.provider === 'copilot') {
      const nextDeviceCode = extractCopilotDeviceCode(promptRawChunk);
      if (nextDeviceCode) {
        setDeviceCode(prev => prev ?? nextDeviceCode);
      }

      const nextVerificationUrl = extractCopilotVerificationUrl(promptRawChunk);
      if (nextVerificationUrl) {
        setVerificationUrl(prev => prev ?? nextVerificationUrl);
      }
    }

    if (
      authState.provider === 'gemini' &&
      !geminiBrowserLaunchPromptHandledRef.current &&
      (promptChunk.includes('do you want to continue') ||
        promptChunk.includes('opening authentication page in your browser'))
    ) {
      geminiBrowserLaunchPromptHandledRef.current = true;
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

    if (authState.provider === 'gemini') {
      const hasFurtherActionPrompt =
        (promptChunk.includes('further action is required to use this service') &&
          promptChunk.includes('verify your account')) ||
        (promptChunk.includes('verify your account') &&
          promptChunk.includes('change authentication')) ||
        promptChunk.includes('support.google.com/accounts?p=al_alert');
      if (hasFurtherActionPrompt) {
        geminiVerificationPromptDetectedRef.current = true;
        sawOauthPromptRef.current = true;
        authCanaryFailedRef.current = true;
        if (!geminiVerificationPromptHandledRef.current) {
          geminiVerificationPromptHandledRef.current = true;
          setTimeout(() => {
            if (!enabled) {
              return;
            }
            terminalState.sendInput(lineBreak);
            providerAuthDebugLog(() => [
              '[ProviderAuth] Confirmed Gemini account verification prompt',
              { mode: authState.mode },
            ]);
          }, 250);
        }

        const verificationUrl =
          extractGeminiVerificationUrlFromPrompt(promptChunk) ||
          GEMINI_ACCOUNT_VERIFICATION_HELP_URL;
        if (
          verificationUrl &&
          !geminiVerificationUrlOpenedRef.current &&
          window.electronAPI?.openExternal
        ) {
          geminiVerificationUrlOpenedRef.current = true;
          void window.electronAPI.openExternal(verificationUrl).catch(() => {});
        }

        if (!geminiVerificationNoticeShownRef.current) {
          geminiVerificationNoticeShownRef.current = true;
          clearTimeouts();
          setAuthState(prev => {
            if (
              prev.provider !== 'gemini' ||
              (prev.status !== 'waiting' && prev.status !== 'launching')
            ) {
              return prev;
            }
            return {
              ...prev,
              status: 'error',
              error:
                'Google requires additional account verification. Complete verification in your browser, then retry sign-in if needed.',
            };
          });
        }
      }
    }

    if (authState.provider === 'claude') {
      if (
        promptChunk.includes('type /login') ||
        promptChunk.includes('run /login') ||
        promptChunk.includes('use /login') ||
        promptChunk.includes('claude>')
      ) {
        claudeReadyForLoginRef.current = true;
      }
    }

    if (
      authState.provider === 'claude' &&
      !sawOauthPromptRef.current &&
      !claudeThemePromptHandledRef.current &&
      (promptChunk.includes('dark mode') ||
        promptChunk.includes('light mode') ||
        promptChunk.includes('colorblind') ||
        promptChunk.includes('syntax highlighting available only in native build') ||
        promptCompactChunk.includes('choosethetextstylethatlooksbestwithyourterminal') ||
        promptCompactChunk.includes('syntaxhighlightingavailableonlyinnativebuild') ||
        promptCompactChunk.includes('welcometoclaudecode'))
    ) {
      claudeThemePromptHandledRef.current = true;
      // Newer Claude CLI can block at first-run appearance prompts.
      // Confirm defaults and continue through native login choices before issuing /login again.
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        providerAuthDebugLog(() => [
          '[ProviderAuth] Handled Claude first-run theme prompt',
          { mode: authState.mode },
        ]);
      }, 250);
    }

    if (
      authState.provider === 'claude' &&
      !sawOauthPromptRef.current &&
      !claudeSafetyPromptHandledRef.current &&
      (promptChunk.includes('quick safety check') ||
        promptChunk.includes('is this a project you created'))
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
      }, 300);
    }

    if (
      authState.provider === 'claude' &&
      !sawOauthPromptRef.current &&
      !claudeEnterPromptHandledRef.current &&
      (promptChunk.includes('press enter') ||
        promptChunk.includes('press return') ||
        promptChunk.includes('hit enter') ||
        promptChunk.includes('continue to proceed'))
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
      !sawOauthPromptRef.current &&
      !claudeLoginChoiceConfirmedRef.current &&
      isClaudeLoginChoicePrompt(promptChunk, promptCompactChunk)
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
      !sawOauthPromptRef.current &&
      !claudeGoogleLoginPromptHandledRef.current &&
      isClaudeGoogleLoginPrompt(promptChunk, promptCompactChunk)
    ) {
      claudeGoogleLoginPromptHandledRef.current = true;
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        claudeReadyForLoginRef.current = false;
        terminalState.sendInput(claudeLineBreak);
        console.warn('[ProviderAuth] Confirmed Claude Google login option with Enter');
      }, 300);
    }

    if (
      authState.provider === 'claude' &&
      !sawOauthPromptRef.current &&
      !claudeRescueAttemptedRef.current &&
      authStartedAtRef.current &&
      Date.now() - authStartedAtRef.current > 9000 &&
      (promptChunk.includes('welcome to claude') ||
        promptChunk.includes("let's get started") ||
        promptChunk.includes('choose the text style') ||
        promptChunk.includes('dark mode') ||
        promptChunk.includes('light mode') ||
        promptChunk.includes('select login method') ||
        promptChunk.includes('continue with google'))
    ) {
      claudeRescueAttemptedRef.current = true;
      console.warn('[ProviderAuth] Claude auth rescue triggered from terminal prompt heuristics');
      providerAuthDebugLog(() => [
        '[ProviderAuth] Claude auth rescue triggered',
        { mode: authState.mode },
      ]);
      setTimeout(() => {
        if (!enabled) {
          return;
        }
        terminalState.sendInput(claudeLineBreak);
        setTimeout(() => {
          if (
            !enabled ||
            sawOauthPromptRef.current ||
            claudeLoginChoiceConfirmedRef.current ||
            claudeGoogleLoginPromptHandledRef.current
          ) {
            return;
          }
          const loginPrompt = terminalPromptBufferRef.current;
          if (
            loginPrompt.includes('type /login') ||
            loginPrompt.includes('run /login') ||
            loginPrompt.includes('use /login') ||
            loginPrompt.includes('claude>')
          ) {
            const sent = maybeSendClaudeLoginCommand('rescue-heuristics');
            if (sent) {
              setTimeout(() => {
                if (!enabled || sawOauthPromptRef.current) {
                  return;
                }
                terminalState.sendInput(claudeLineBreak);
              }, 350);
            }
          }
        }, 850);
      }, 250);
    }

    if (
      authState.provider === 'claude' &&
      !sawOauthPromptRef.current &&
      claudeReadyForLoginRef.current
    ) {
      setTimeout(() => {
        const sent = maybeSendClaudeLoginCommand('ready-prompt');
        if (sent) {
          console.info('[ProviderAuth] Sent /login after Claude prompt');
        }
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
      if (authDialogHints.some(hint => promptChunk.includes(hint))) {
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
    maybeSendClaudeLoginCommand,
    clearTimeouts,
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
      firstOutputAtRef.current = null;
      terminalPromptBufferRef.current = '';
      sawOauthPromptRef.current = false;
      claudeSafetyPromptHandledRef.current = false;
      claudeEnterPromptHandledRef.current = false;
      claudeThemePromptHandledRef.current = false;
      claudeLoginCommandAttemptsRef.current = 0;
      claudeLoginCommandAttemptedAtRef.current = null;
      claudeReadyForLoginRef.current = false;
      claudeLoginChoiceConfirmedRef.current = false;
      claudeGoogleLoginPromptHandledRef.current = false;
      claudeRescueAttemptedRef.current = false;
      authDialogConfirmedRef.current = false;
      geminiBrowserLaunchPromptHandledRef.current = false;
      geminiVerificationPromptDetectedRef.current = false;
      geminiVerificationPromptHandledRef.current = false;
      geminiVerificationNoticeShownRef.current = false;
      authCanaryInFlightRef.current = false;
      authCanaryPassedRef.current = false;
      authCanaryFailedRef.current = false;
      geminiVerificationUrlOpenedRef.current = false;
      // Codex receives an explicit "login" command as part of terminal launch.
      // Claude still benefits from deterministic Enter + /login priming to get past
      // first-run prompts and reliably open OAuth from setup retries.
      skipAuthSequenceRef.current = provider === 'codex';
      setAuthState({
        provider,
        mode,
        status: 'launching',
        error: null,
        terminalSessionId: null,
      });
      providerAuthDebugLog('[ProviderAuth] Launching provider auth', { provider, mode });

      if (provider === 'aglit') {
        try {
          const status = await fetchProviderSetupStatus();
          const authenticated = isProviderAuthenticated(
            provider,
            status.cliStatus,
            status.providerSettings ?? null
          );
          setAuthState({
            provider,
            mode,
            status: authenticated ? 'authenticated' : 'error',
            error: authenticated
              ? null
              : "Aglit uses Aglit's model first, then falls back to model providers on this computer. Connect Claude, Codex, Gemini, or Copilot to enable local fallback.",
            terminalSessionId: null,
          });
          if (authenticated && onAuthenticatedRef.current) {
            onAuthenticatedRef.current(provider);
          }
        } catch (error) {
          setAuthState({
            provider,
            mode,
            status: 'error',
            error:
              error instanceof Error ? error.message : 'Failed to resolve Aglit provider status.',
            terminalSessionId: null,
          });
        }
        return;
      }

      if (mode === 'login') {
        try {
          const status = await fetchProviderSetupStatus();
          const alreadyAuthenticated = isProviderAuthenticated(
            provider,
            status.cliStatus,
            status.providerSettings ?? null
          );
          if (alreadyAuthenticated) {
            authCanaryInFlightRef.current = true;
            const canary = await runProviderOauthCanary(provider);
            authCanaryInFlightRef.current = false;
            if (!canary.ok) {
              authCanaryFailedRef.current = true;
              const fallbackVerificationUrl =
                canary.errorType === 'auth_required' ? GEMINI_ACCOUNT_VERIFICATION_HELP_URL : null;
              if (
                (canary.verificationUrl || fallbackVerificationUrl) &&
                !geminiVerificationUrlOpenedRef.current &&
                window.electronAPI?.openExternal
              ) {
                geminiVerificationUrlOpenedRef.current = true;
                void window.electronAPI
                  .openExternal(canary.verificationUrl || fallbackVerificationUrl || '')
                  .catch(() => {});
              }
              setAuthState({
                provider,
                mode,
                status: 'error',
                error: canary.errorMessage || 'Provider verification failed.',
                terminalSessionId: null,
              });
              return;
            }
            authCanaryPassedRef.current = true;
            setAuthState({
              provider,
              mode,
              status: 'authenticated',
              error: null,
              terminalSessionId: null,
            });
            if (onAuthenticatedRef.current) {
              onAuthenticatedRef.current(provider);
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
    [clearTimeouts, runProviderOauthCanary]
  );

  const sendAuthSequence = useCallback(
    (reason: 'output' | 'timeout') => {
      if (!enabled || !authState.provider || !authState.terminalSessionId) {
        return;
      }
      if (authSequenceSentRef.current) {
        return;
      }
      const slowerProvider = authState.provider === 'gemini' || authState.provider === 'claude';
      if (reason === 'output' && slowerProvider && firstOutputAtRef.current) {
        const elapsed = Date.now() - firstOutputAtRef.current;
        const delayTarget = 2000;
        if (elapsed < delayTarget) {
          if (!authSequenceDelayTimerRef.current) {
            authSequenceDelayTimerRef.current = setTimeout(() => {
              authSequenceDelayTimerRef.current = null;
              sendAuthSequence('output');
            }, delayTarget - elapsed);
          }
          return;
        }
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
          if (
            !enabled ||
            sawOauthPromptRef.current ||
            claudeLoginChoiceConfirmedRef.current ||
            claudeGoogleLoginPromptHandledRef.current
          ) {
            return;
          }
          const sent = maybeSendClaudeLoginCommand('priming-fallback');
          if (!sent) {
            return;
          }
          setTimeout(() => {
            if (!enabled || sawOauthPromptRef.current) {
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
      maybeSendClaudeLoginCommand,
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
    if (
      !enabled ||
      authState.provider !== 'claude' ||
      authState.status !== 'waiting' ||
      !authState.terminalSessionId
    ) {
      return;
    }

    const rescueTimer = setTimeout(() => {
      if (!enabled || claudeRescueAttemptedRef.current || sawOauthPromptRef.current) {
        return;
      }
      claudeRescueAttemptedRef.current = true;
      console.warn('[ProviderAuth] Claude auth timed rescue triggered');
      providerAuthDebugLog(() => ['[ProviderAuth] Claude auth timed rescue triggered']);
      terminalState.sendInput(claudeLineBreak);
      setTimeout(() => {
        if (
          !enabled ||
          sawOauthPromptRef.current ||
          claudeLoginChoiceConfirmedRef.current ||
          claudeGoogleLoginPromptHandledRef.current
        ) {
          return;
        }
        const loginPrompt = terminalPromptBufferRef.current;
        if (
          loginPrompt.includes('type /login') ||
          loginPrompt.includes('run /login') ||
          loginPrompt.includes('use /login') ||
          loginPrompt.includes('claude>')
        ) {
          const sent = maybeSendClaudeLoginCommand('timed-rescue');
          if (sent) {
            setTimeout(() => {
              if (!enabled || sawOauthPromptRef.current) {
                return;
              }
              terminalState.sendInput(claudeLineBreak);
            }, 350);
          }
        }
      }, 900);
    }, 12000);

    return () => clearTimeout(rescueTimer);
  }, [
    authState.provider,
    authState.status,
    authState.terminalSessionId,
    enabled,
    maybeSendClaudeLoginCommand,
    terminalState.sendInput,
  ]);

  useEffect(() => {
    if (
      !enabled ||
      authState.provider !== 'claude' ||
      authState.status !== 'waiting' ||
      !authState.terminalSessionId
    ) {
      return;
    }

    // Claude occasionally ignores the first /login while the first-run prompt
    // pipeline is still settling. Re-issue /login on a bounded cadence until
    // OAuth prompt evidence appears.
    const kickInterval = setInterval(() => {
      if (
        !enabled ||
        sawOauthPromptRef.current ||
        claudeLoginChoiceConfirmedRef.current ||
        claudeGoogleLoginPromptHandledRef.current
      ) {
        return;
      }
      terminalState.sendInput(claudeLineBreak);
      void maybeSendClaudeLoginCommand('scheduled-kick');
    }, 3500);

    return () => clearInterval(kickInterval);
  }, [
    authState.provider,
    authState.status,
    authState.terminalSessionId,
    enabled,
    maybeSendClaudeLoginCommand,
    terminalState.sendInput,
  ]);

  useEffect(() => {
    if (
      !enabled ||
      authState.provider !== 'gemini' ||
      authState.status !== 'waiting' ||
      !authState.terminalSessionId
    ) {
      return;
    }

    const startTime = authStartedAtRef.current ?? Date.now();
    const loginTimeoutMs = 90_000;
    const elapsedMs = Date.now() - startTime;
    const remainingMs = Math.max(0, loginTimeoutMs - elapsedMs);

    const timer = setTimeout(() => {
      if (!enabled) {
        return;
      }
      setAuthState(prev => {
        if (prev.provider !== 'gemini' || prev.status !== 'waiting') {
          return prev;
        }
        return {
          ...prev,
          status: 'error',
          error: geminiVerificationPromptDetectedRef.current
            ? 'Google account verification is still required. Finish verification in your browser, or switch to a verified account and retry.'
            : 'Gemini sign-in timed out. Try again and complete all browser verification prompts.',
        };
      });
    }, remainingMs);

    return () => clearTimeout(timer);
  }, [authState.provider, authState.status, authState.terminalSessionId, enabled]);

  useEffect(() => {
    const provider = authState.provider;
    if (
      !enabled ||
      !provider ||
      authState.status === 'authenticated' ||
      authState.status === 'error'
    ) {
      return;
    }

    let cancelled = false;
    const checkAuth = async () => {
      try {
        if (authCanaryFailedRef.current) {
          return;
        }
        const reloginStart = authStartedAtRef.current;
        if (authState.mode === 'relogin' && reloginStart && Date.now() - reloginStart < 4000) {
          return;
        }
        const status = await fetchProviderSetupStatus();
        const authenticated = isProviderAuthenticated(
          provider,
          status.cliStatus,
          status.providerSettings ?? null
        );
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

        if (!authCanaryPassedRef.current) {
          if (authCanaryInFlightRef.current) {
            return;
          }
          authCanaryInFlightRef.current = true;
          const canary = await runProviderOauthCanary(provider);
          authCanaryInFlightRef.current = false;
          if (cancelled) {
            return;
          }
          if (!canary.ok) {
            authCanaryFailedRef.current = true;
            const fallbackVerificationUrl =
              canary.errorType === 'auth_required' ? GEMINI_ACCOUNT_VERIFICATION_HELP_URL : null;
            if (
              (canary.verificationUrl || fallbackVerificationUrl) &&
              !geminiVerificationUrlOpenedRef.current &&
              window.electronAPI?.openExternal
            ) {
              geminiVerificationUrlOpenedRef.current = true;
              void window.electronAPI
                .openExternal(canary.verificationUrl || fallbackVerificationUrl || '')
                .catch(() => {});
            }
            clearTimeouts();
            setAuthState(prev => ({
              ...prev,
              status: 'error',
              error: canary.errorMessage || 'Provider verification failed.',
            }));
            return;
          }
          authCanaryPassedRef.current = true;
        }

        setAuthState(prev => ({ ...prev, status: 'authenticated', error: null }));
        if (!authCallbackFiredRef.current && onAuthenticatedRef.current) {
          authCallbackFiredRef.current = true;
          onAuthenticatedRef.current(provider);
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
  }, [
    authState.mode,
    authState.provider,
    authState.status,
    clearTimeouts,
    enabled,
    runProviderOauthCanary,
  ]);

  return {
    provider: authState.provider,
    mode: authState.mode,
    status: authState.status,
    error: authState.error,
    waitingHint,
    deviceCode,
    verificationUrl,
    terminalState,
    launch,
    reset,
  };
}
