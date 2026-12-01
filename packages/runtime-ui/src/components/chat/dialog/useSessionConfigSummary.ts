import { useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';

import { getDefaultModelForProvider } from '../../../utils/providerSettings';
import type { SessionConfigSummary } from './SessionDetailsTab';
import type { ChatAgentSummary } from './types';

interface UseSessionConfigSummaryArgs {
  currentSession: SessionConversation | null | undefined;
  agent: ChatAgentSummary | null | undefined;
  employeeId: string;
  sessionId?: string | null;
  systemChatProvider?: string | null;
}

export function useSessionConfigSummary({
  currentSession,
  agent,
  employeeId,
  sessionId,
  systemChatProvider,
}: UseSessionConfigSummaryArgs): SessionConfigSummary {
  return useMemo(() => {
    const sessionProviderSettings = currentSession?.sessionContext?.providerSettings ?? null;
    const hasSessionProviderSettings =
      Boolean(sessionProviderSettings?.chatProvider) ||
      Boolean(sessionProviderSettings?.chatModel);

    let normalizedProvider: ReturnType<typeof normalizeProviderInput> | null = null;
    let providerValue: string | null = null;
    let modelValue: string | null = null;

    if (hasSessionProviderSettings) {
      normalizedProvider =
        typeof sessionProviderSettings?.chatProvider === 'string'
          ? normalizeProviderInput(sessionProviderSettings.chatProvider)
          : null;
      providerValue = providerDisplayLabel(normalizedProvider ?? null);
      modelValue =
        sessionProviderSettings?.chatModel ??
        (normalizedProvider
          ? (getDefaultModelForProvider(normalizedProvider) ?? 'Not recorded')
          : 'Not recorded');
    } else {
      const agentChatProvider = agent?.providerSettings?.chatProvider;
      const effectiveAgentProvider =
        (agentChatProvider as string) === 'system' ? null : agentChatProvider;
      const rawProvider = effectiveAgentProvider ?? systemChatProvider ?? null;
      normalizedProvider =
        typeof rawProvider === 'string' ? normalizeProviderInput(rawProvider) : rawProvider;
      providerValue = providerDisplayLabel(normalizedProvider ?? null);

      const agentChatModel = effectiveAgentProvider ? agent?.providerSettings?.chatModel : null;
      modelValue =
        agentChatModel ??
        (normalizedProvider
          ? (getDefaultModelForProvider(normalizedProvider) ?? 'Not recorded')
          : 'Not recorded');
    }

    const rawAgentVersion =
      currentSession?.sessionContext?.agentVersion ??
      (hasSessionProviderSettings ? null : agent?.version) ??
      null;
    const agentVersionValue = rawAgentVersion !== null ? String(rawAgentVersion) : null;
    const agentNameValue = agent?.name?.trim() || 'Assistant';
    return {
      provider: providerValue,
      providerRaw: normalizedProvider ?? null,
      model: modelValue,
      agentVersion: agentVersionValue,
      agentName: agentNameValue,
    };
  }, [agent, employeeId, currentSession, sessionId, systemChatProvider]);
}
