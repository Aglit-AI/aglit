import { useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';

import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
} from '../../../utils/providerSettings';
import type { SessionConfigSummary } from './SessionDetailsTab';
import type { ChatAgentSummary } from './types';

interface UseSessionConfigSummaryArgs {
  currentSession: SessionConversation | null | undefined;
  agent: ChatAgentSummary | null | undefined;
  agentId: string;
  sessionId?: string | null;
  systemChatProvider?: string | null;
  systemVisionProvider?: string | null;
}

export function useSessionConfigSummary({
  currentSession,
  agent,
  agentId,
  sessionId,
  systemChatProvider,
  systemVisionProvider,
}: UseSessionConfigSummaryArgs): SessionConfigSummary {
  return useMemo(() => {
    const sessionProviderSettings = currentSession?.sessionContext?.providerSettings ?? null;
    const hasSessionProviderSettings =
      Boolean(sessionProviderSettings?.chatProvider) ||
      Boolean(sessionProviderSettings?.chatModel) ||
      Boolean(sessionProviderSettings?.visionProvider) ||
      Boolean(sessionProviderSettings?.visionModel);

    let normalizedProvider: ReturnType<typeof normalizeProviderInput> | null = null;
    let providerValue: string | null = null;
    let modelValue: string | null = null;
    let normalizedVisionProvider: ReturnType<typeof normalizeProviderInput> | null = null;
    let visionProviderValue: string | null = null;
    let visionModelValue: string | null = null;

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

      normalizedVisionProvider =
        typeof sessionProviderSettings?.visionProvider === 'string'
          ? normalizeProviderInput(sessionProviderSettings.visionProvider)
          : null;
      if (!normalizedVisionProvider && normalizedProvider) {
        normalizedVisionProvider = normalizedProvider;
      }
      visionProviderValue = providerDisplayLabel(normalizedVisionProvider ?? null) || 'Unknown';
      visionModelValue =
        sessionProviderSettings?.visionModel ??
        (normalizedVisionProvider
          ? (getDefaultVisionModelForProvider(normalizedVisionProvider) ?? 'Not recorded')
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

      const agentVisionProvider = agent?.providerSettings?.visionProvider;
      const effectiveAgentVisionProvider =
        (agentVisionProvider as string) === 'system' ? null : agentVisionProvider;
      const rawVisionProvider = effectiveAgentVisionProvider ?? systemVisionProvider ?? null;
      normalizedVisionProvider =
        typeof rawVisionProvider === 'string'
          ? normalizeProviderInput(rawVisionProvider)
          : rawVisionProvider;
      visionProviderValue = providerDisplayLabel(normalizedVisionProvider ?? null);

      const agentVisionModel = effectiveAgentVisionProvider
        ? agent?.providerSettings?.visionModel
        : null;
      visionModelValue =
        agentVisionModel ??
        (normalizedVisionProvider
          ? (getDefaultVisionModelForProvider(normalizedVisionProvider) ?? 'Not recorded')
          : 'Not recorded');
    }

    const rawAgentVersion =
      currentSession?.sessionContext?.agentVersion ??
      (hasSessionProviderSettings ? null : agent?.version) ??
      null;
    const agentVersionValue = rawAgentVersion !== null ? String(rawAgentVersion) : null;
    const agentNameValue = agent?.name ?? currentSession?.agentName ?? agentId;
    return {
      provider: providerValue,
      providerRaw: normalizedProvider ?? null,
      model: modelValue,
      visionProvider: visionProviderValue || 'Unknown',
      visionProviderRaw: normalizedVisionProvider ?? null,
      visionModel: visionModelValue ?? 'Not recorded',
      agentVersion: agentVersionValue,
      agentName: agentNameValue,
    };
  }, [agent, agentId, currentSession, sessionId, systemChatProvider, systemVisionProvider]);
}
