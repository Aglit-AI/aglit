import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';

import type { ChatAgentSummary } from './types';
import type { ProviderQuotaDialogState } from './useProviderErrorEvents';

type UseProviderQuotaDialogSyncParams = {
  currentSession: SessionConversation | null;
  resolvedAgent: ChatAgentSummary | null;
  lastQuotaDialogSignatureRef: MutableRefObject<Record<string, string>>;
  setProviderQuotaDialog: Dispatch<SetStateAction<ProviderQuotaDialogState | null>>;
  setProviderQuotaDialogOpen: Dispatch<SetStateAction<boolean>>;
  ensureDate: (value: Date | string | number) => Date;
  isAuthErrorMessage: (value: string) => boolean;
};

export const useProviderQuotaDialogSync = ({
  currentSession,
  resolvedAgent,
  lastQuotaDialogSignatureRef,
  setProviderQuotaDialog,
  setProviderQuotaDialogOpen,
  ensureDate,
  isAuthErrorMessage,
}: UseProviderQuotaDialogSyncParams): void => {
  useEffect(() => {
    const clearDialog = () => {
      setProviderQuotaDialog(null);
      setProviderQuotaDialogOpen(false);
    };
    const session = currentSession;
    if (!session?.id) {
      clearDialog();
      return;
    }
    const messages = session.messages ?? [];
    if (messages.length === 0) {
      clearDialog();
      return;
    }

    let latestMessage: SessionMessage | null = null;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const entry = messages[index];
      if (entry.role !== 'assistant' && entry.role !== 'user') {
        continue;
      }
      latestMessage = entry;
      break;
    }
    if (
      !latestMessage ||
      latestMessage.role !== 'assistant' ||
      typeof latestMessage.content !== 'string'
    ) {
      clearDialog();
      return;
    }

    const metadata =
      latestMessage.metadata && typeof latestMessage.metadata === 'object'
        ? (latestMessage.metadata as Record<string, string>)
        : undefined;
    const providerEventType =
      typeof metadata?.providerEventType === 'string' ? metadata.providerEventType : null;
    const messageText = latestMessage.content.trim();
    const isQuotaEvent = providerEventType === 'provider_quota_exceeded';
    const isAuthEvent = providerEventType === 'provider_error' && isAuthErrorMessage(messageText);
    if (!isQuotaEvent && !isAuthEvent) {
      clearDialog();
      return;
    }

    const timestampValue = ensureDate(latestMessage.timestamp ?? Date.now()).getTime();
    const signature = `${latestMessage.role}:${messageText}:${timestampValue}`;
    const lastSignature = lastQuotaDialogSignatureRef.current[session.id];
    if (lastSignature === signature) {
      return;
    }
    lastQuotaDialogSignatureRef.current[session.id] = signature;

    const providerFromMetadata =
      typeof metadata?.provider === 'string' ? metadata.provider.trim() : null;
    const normalizedProvider =
      normalizeProviderInput(providerFromMetadata) ??
      normalizeProviderInput(session.sessionContext?.providerSettings?.chatProvider) ??
      normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
      null;
    const providerDisplay =
      normalizedProvider !== null ? providerDisplayLabel(normalizedProvider) : null;
    const providerLabel =
      providerDisplay ??
      (providerFromMetadata && providerFromMetadata.length > 0 ? providerFromMetadata : 'Provider');

    setProviderQuotaDialog({
      provider: normalizedProvider,
      providerLabel,
      message: messageText,
      sessionId: session.id,
      kind: isAuthEvent ? 'account' : 'quota',
    });
    setProviderQuotaDialogOpen(true);
  }, [
    currentSession,
    ensureDate,
    isAuthErrorMessage,
    lastQuotaDialogSignatureRef,
    resolvedAgent?.providerSettings?.chatProvider,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
  ]);
};
