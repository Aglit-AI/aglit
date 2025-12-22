import { useState, useCallback } from 'react';
import { Provider, UpdateUserSettingsRequest } from '@aglit-ai/types';
import api from '@/api/api-client';
import {
  ProviderSetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
  providerSupportsVision,
  resolveVisionModelRecommendation,
} from '@/utils/providerSettings';

export function useProviderSetup(initial?: ProviderSetupStatus | null) {
  const [status, setStatus] = useState<ProviderSetupStatus | null>(initial ?? null);
  const [providerSelection, setProviderSelection] = useState<Provider | null>(
    initial?.providerSettings?.chatProvider ?? null
  );
  const [providerModelInput, setProviderModelInput] = useState(
    initial?.providerSettings?.chatModel ?? ''
  );
  const [visionProviderSelection, setVisionProviderSelection] = useState<Provider | null>(
    initial?.providerSettings?.visionProvider ?? null
  );
  const [visionProviderModelInput, setVisionProviderModelInput] = useState(
    initial?.providerSettings?.visionModel ?? ''
  );
  const [userModifiedProvider, setUserModifiedProvider] = useState(false);
  const [userModifiedModel, setUserModifiedModel] = useState(false);
  const [userModifiedVisionProvider, setUserModifiedVisionProvider] = useState(false);
  const [userModifiedVisionModel, setUserModifiedVisionModel] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const previousProvider = providerSelection;
    const previousVisionProvider = visionProviderSelection;
    const next = await fetchProviderSetupStatus();
    setStatus(next);
    const providerConfigured = Boolean(next.providerConfigured);
    const visionConfigured = Boolean(next.visionProviderConfigured);
    const nextChatProvider = next.providerSettings?.chatProvider ?? null;
    const nextChatModel = next.providerSettings?.chatModel;
    const nextVisionProvider = next.providerSettings?.visionProvider ?? null;
    const nextVisionModel = next.providerSettings?.visionModel;
    if (!userModifiedProvider) {
      setProviderSelection(providerConfigured ? nextChatProvider : null);
    } else if (nextChatProvider === null && providerSelection !== null) {
      // Reset selection when backend is cleared, even if user had modified previously
      setUserModifiedProvider(false);
      setProviderSelection(null);
    }

    if (!userModifiedModel) {
      const providerChanged =
        Boolean(previousProvider) && Boolean(nextChatProvider) && previousProvider !== nextChatProvider;
      const defaultModel = providerConfigured ? getDefaultModelForProvider(nextChatProvider) : '';
      setProviderModelInput(providerChanged ? defaultModel ?? '' : nextChatModel ?? defaultModel ?? '');
    } else if (!nextChatModel && providerSelection === null) {
      setUserModifiedModel(false);
      setProviderModelInput('');
    }

    if (!userModifiedVisionProvider) {
      setVisionProviderSelection(
        visionConfigured
          ? nextVisionProvider ?? (providerSupportsVision(nextChatProvider) ? nextChatProvider : null)
          : null
      );
    } else if (nextVisionProvider === null && visionProviderSelection !== null) {
      setUserModifiedVisionProvider(false);
      setVisionProviderSelection(null);
    }

    if (!userModifiedVisionModel) {
      const visionProviderChanged =
        Boolean(previousVisionProvider) &&
        Boolean(nextVisionProvider) &&
        previousVisionProvider !== nextVisionProvider;
      const visionDefaultModel = visionConfigured
        ? getDefaultVisionModelForProvider(nextVisionProvider)
        : '';
      setVisionProviderModelInput(visionProviderChanged ? visionDefaultModel ?? '' : nextVisionModel ?? visionDefaultModel ?? '');
    } else if (!nextVisionModel && visionProviderSelection === null) {
      setUserModifiedVisionModel(false);
      setVisionProviderModelInput('');
    }
    return next;
  }, [
    providerSelection,
    visionProviderSelection,
    userModifiedProvider,
    userModifiedModel,
    userModifiedVisionProvider,
    userModifiedVisionModel,
  ]);

  const save = useCallback(async () => {
    const finalProvider = providerSelection ?? 'gemini';

    setIsSaving(true);
    try {
      const trimmedModel = providerModelInput.trim();
      const trimmedVisionModel = visionProviderModelInput.trim();
      const previousProvider = status?.providerSettings?.chatProvider;
      const previousModel = status?.providerSettings?.chatModel;
      const previousVisionProvider = status?.providerSettings?.visionProvider;
      const previousVisionModel = status?.providerSettings?.visionModel;
      const providerChanged = Boolean(previousProvider) && previousProvider !== finalProvider;
      const modelUnchangedFromPrevious =
        trimmedModel.length === 0 ||
        (previousModel ? previousModel.trim() : '') === trimmedModel;
      const modelToPersist =
        providerChanged && modelUnchangedFromPrevious
          ? undefined
          : trimmedModel.length > 0
          ? trimmedModel
          : undefined;
      const resolvedVisionProvider =
        visionProviderSelection || (providerSupportsVision(finalProvider) ? finalProvider : null);

      const visionChanged =
        Boolean(previousVisionProvider) &&
        Boolean(resolvedVisionProvider) &&
        previousVisionProvider !== resolvedVisionProvider;
      const visionModelUnchangedFromPrevious =
        trimmedVisionModel.length === 0 ||
        (previousVisionModel ? previousVisionModel.trim() : '') === trimmedVisionModel;
      const resolvedVisionModel =
        trimmedVisionModel.length > 0
          ? trimmedVisionModel
          : getDefaultVisionModelForProvider(resolvedVisionProvider) ??
            resolveVisionModelRecommendation(resolvedVisionProvider, providerModelInput) ??
            undefined;
      const visionModelToPersist =
        visionChanged && visionModelUnchangedFromPrevious ? undefined : resolvedVisionModel;

      await api.call<{ success: boolean }, UpdateUserSettingsRequest>({
        method: 'PUT',
        path: '/system/user-settings',
        body: {
          providerSettings: {
            chatProvider: finalProvider,
            chatModel: modelToPersist,
            visionProvider: resolvedVisionProvider,
            visionModel: visionModelToPersist,
          },
        },
      });
      setUserModifiedProvider(false);
      setUserModifiedModel(false);
      setUserModifiedVisionProvider(false);
      setUserModifiedVisionModel(false);
      const updated = await refresh();
      setError(null);
      return updated;
    } catch (err) {
      console.error('[ProviderSetup] Failed to save provider configuration:', err);
      setError('Failed to save provider configuration. Please try again.');
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [providerSelection, providerModelInput, refresh, status]);

  return {
    status,
    providerSelection,
    providerModelInput,
    visionProviderSelection,
    visionProviderModelInput,
    setProviderSelection,
    setProviderModelInput,
    setVisionProviderSelection,
    setVisionProviderModelInput,
    setUserModifiedProvider,
    setUserModifiedModel,
    setUserModifiedVisionProvider,
    setUserModifiedVisionModel,
    isSaving,
    error,
    setError,
    refresh,
    save,
  };
}
