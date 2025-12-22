import { Dialog } from '@/components/Dialog';
import { useStandaloneTerminalStream } from '@/components/terminal/useStandaloneTerminalStream';
import api from '@/api/api-client';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';
import { useCallback, useEffect, useState } from 'react';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
} from '@/utils/providerSettings';
import { ProviderSetupStatus } from '@/utils/setupChecks';

import { Loader2 } from 'lucide-react';
import { UpdateUserSettingsRequest } from '@aglit-ai/types';
interface GeminiAutoSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onTerminalFinished?: () => void;
}

export function GeminiAutoSetupDialog({
  isOpen,
  onClose,
  onTerminalFinished,
}: GeminiAutoSetupDialogProps) {
  usePerformanceMonitor('GeminiAutoSetupDialog');
  useWhyDidYouUpdate('GeminiAutoSetupDialog', { isOpen });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasGeminiCredentials, setHasGeminiCredentials] = useState(false);
  const [terminalConfig, setTerminalConfig] = useState<{
    terminalSessionId: string;
  } | null>(null);

  const launchGeminiTerminal = useCallback(async () => {
    const response = await api.call<{
      success: boolean;
      data?: { sessionId: string; streamId: string; windowId?: string };
      error?: string;
    }>({
      method: 'POST',
      path: '/system/setup/providers/:providerId/login-terminal',
      params: { providerId: 'gemini' },
    });

    if (!response?.success || !response.data) {
      throw new Error(response?.error || 'Unable to launch the CLI login. Try again in a moment.');
    }

    setErrorMessage(null);
    const config = {
      terminalSessionId: response.data.windowId ?? response.data.sessionId,
    };
    setTerminalConfig(config);
    return config;
  }, []);

  const startTerminal = useCallback(async () => {
    setLaunching(true);
    try {
      await launchGeminiTerminal();
    } catch (error) {
      setErrorMessage(error.message || 'Unable to launch the CLI login. Try again in a moment.');
    } finally {
      setLaunching(false);
    }
  }, [launchGeminiTerminal]);

  const terminalState = useStandaloneTerminalStream({
    windowId: terminalConfig?.terminalSessionId ?? null,
    enabled: isOpen && Boolean(terminalConfig),
  });

  const checkGeminiCredentials = useCallback(async () => {
    try {
      const response = await api.call<{ success: boolean; data?: { exists: boolean } }>({
        method: 'GET',
        path: '/system/setup/providers/gemini/credentials',
      });
      const exists = Boolean(response?.data?.exists);
      setHasGeminiCredentials(exists);
      return exists;
    } catch {
      setHasGeminiCredentials(false);
      return false;
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setErrorMessage(null);
      setTerminalConfig(null);
      setHasGeminiCredentials(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || terminalConfig || launching) {
      return;
    }

    void startTerminal();
  }, [isOpen, terminalConfig, launching, startTerminal]);

  useEffect(() => {
    if (isOpen) {
      void checkGeminiCredentials();
    }
  }, [isOpen, checkGeminiCredentials]);

  useEffect(() => {
    if (!terminalConfig || !isOpen) {
      return;
    }
    // Queue a newline to kick off the CLI flow.
    const timer = setTimeout(() => {
      terminalState.sendInput?.('\r');
    }, 400);
    return () => clearTimeout(timer);
  }, [terminalConfig, isOpen, terminalState]);

  useEffect(() => {
    if (!isOpen || terminalState.status !== 'ended') {
      return;
    }

    void (async () => {
      const exists = await checkGeminiCredentials();
      if (exists) {
        onTerminalFinished?.();
      }
    })();
  }, [isOpen, terminalState.status, onTerminalFinished, checkGeminiCredentials]);

  useEffect(() => {
    if (!isOpen || hasGeminiCredentials) {
      return;
    }

    const interval = setInterval(() => {
      void checkGeminiCredentials();
    }, 2500);

    return () => clearInterval(interval);
  }, [isOpen, hasGeminiCredentials, checkGeminiCredentials]);

  const handleConfirmOAuth = useCallback(async () => {
    try {
      setSaving(true);
      setErrorMessage(null);

      // Nudge the CLI to re-open the OAuth page by simulating Enter.
      if (terminalState.status !== 'ended') {
        terminalState.sendInput?.('\r');
      }

      const exists = await checkGeminiCredentials();
      if (!exists) {
        setErrorMessage(
          'Gemini credentials not detected yet (expected ~/.gemini). Complete login and try again—this can take a few seconds while we open your browser for OAuth.'
        );
        return;
      }

      const model = getDefaultModelForProvider('gemini');
      const visionModel = getDefaultVisionModelForProvider('gemini');
      await api.call<{ success: boolean }, UpdateUserSettingsRequest>({
        method: 'PUT',
        path: '/system/user-settings',
      body: {
        providerSettings: {
          chatProvider: 'gemini',
          chatModel: model ?? undefined,
          visionProvider: 'gemini',
          visionModel: visionModel ?? undefined,
        },
      },
    });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<ProviderSetupStatus>('aglit-provider-setup-updated', {
            detail: {
              providerSettings: {
                chatProvider: 'gemini',
                chatModel: model ?? undefined,
                visionProvider: 'gemini',
                visionModel: visionModel ?? undefined,
              },
              providerConfigured: true,
              providerAuthenticated: true,
              visionProviderConfigured: true,
              visionProviderAuthenticated: true,
              cliStatus: {
                claudeCodeLoggedIn: false,
                codexLoggedIn: false,
                geminiCodeLoggedIn: true,
                qwenLoggedIn: false,
                codexEvidencePaths: [],
                claudeCodeEvidencePaths: [],
                geminiCodeEvidencePaths: [],
                qwenEvidencePaths: [],
              },
            },
          })
        );

        // Fire-and-forget: Prime the Gemini model by sending a warmup request to root-agent.
        // This caches tool definitions and tokens, making the first real user message faster.
        const electronAPI = (window as any).electronAPI;
        if (electronAPI?.agentSessions?.executeOneShot) {
          const warmupStreamId = crypto.randomUUID();
          console.log('[GeminiSetup] Priming Gemini model with warmup request...');
          electronAPI.agentSessions
            .executeOneShot({
              agentId: 'root-agent',
              query: 'hi',
              streamId: warmupStreamId,
              suppressUserMessageLog: true,
            })
            .then(() => {
              console.log('[GeminiSetup] Warmup request completed');
            })
            .catch((err: Error) => {
              console.warn('[GeminiSetup] Warmup request failed (non-fatal):', err);
            });
        }
      }

      onTerminalFinished?.();
    } catch (error) {
      setErrorMessage(
        (error as Error)?.message || 'Failed to save Gemini as your provider. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  }, [onTerminalFinished, checkGeminiCredentials, terminalState.status, terminalState.sendInput]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Quick start with Gemini"
      description="We're launching the Gemini CLI in the background. In the CLI window, click the subscription prompt to start Google OAuth, finish in your browser, then come back here. After setup, we'll prime the model with a sample request to make your first message faster. You can change chat and vision models anytime in Settings → System."
      maxWidth="3xl"
    >
      <div className="flex flex-col gap-3">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handleConfirmOAuth()}
            disabled={saving || launching}
            className="inline-flex items-center justify-center gap-2 rounded-md border border-cyan-400/40 bg-cyan-400/20 px-4 py-2 text-sm font-semibold text-cyan-100 transition hover:border-cyan-300/60 hover:text-white disabled:opacity-60"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>Finish Setup</span>
          </button>
        </div>

        {errorMessage && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
            {errorMessage}
          </div>
        )}
      </div>
    </Dialog>
  );
}
