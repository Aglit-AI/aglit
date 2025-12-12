import { useState, useCallback } from 'react';
import { Provider } from '@aglit-ai/types';
import api from '@/hooks/api';
import {
  ProviderSetupStatus,
  fetchProviderSetupStatus,
} from '@/utils/setupChecks';
import { getDefaultModelForProvider } from '@/utils/providerSettings';

export function useProviderSetup(initial?: ProviderSetupStatus | null) {
  const [status, setStatus] = useState<ProviderSetupStatus | null>(initial ?? null);
  const [providerSelection, setProviderSelection] = useState<Provider | null>(
    initial?.provider ?? null
  );
  const [providerModelInput, setProviderModelInput] = useState(initial?.model ?? '');
  const [userModifiedProvider, setUserModifiedProvider] = useState(false);
  const [userModifiedModel, setUserModifiedModel] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const previousProvider = providerSelection;
    const next = await fetchProviderSetupStatus();
    setStatus(next);
    if (!userModifiedProvider) {
      setProviderSelection(next.provider ?? null);
    }
    if (!userModifiedModel) {
      const providerChanged =
        Boolean(previousProvider) && Boolean(next.provider) && previousProvider !== next.provider;
      const defaultModel = getDefaultModelForProvider(next.provider);
      setProviderModelInput(
        providerChanged ? defaultModel ?? '' : next.model ?? defaultModel ?? ''
      );
    }
    return next;
  }, [providerSelection, userModifiedProvider, userModifiedModel]);

  const save = useCallback(async () => {
    if (!providerSelection) {
      setError('Select a provider before saving.');
      return null;
    }

    setIsSaving(true);
    try {
      const trimmedModel = providerModelInput.trim();
      const providerChanged =
        Boolean(status?.provider) && Boolean(providerSelection) && status?.provider !== providerSelection;
      const modelUnchangedFromPrevious =
        trimmedModel.length === 0 ||
        (status?.model ? status.model.trim() : '') === trimmedModel;
      const modelToPersist =
        providerChanged && modelUnchangedFromPrevious
          ? null
          : trimmedModel.length > 0
            ? trimmedModel
            : null;
      await api.call({
        method: 'PUT',
        path: '/system/user-settings',
        body: {
          llmProvider: providerSelection,
          model: modelToPersist,
        },
      });
      setUserModifiedProvider(false);
      setUserModifiedModel(false);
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
    setProviderSelection,
    setProviderModelInput,
    setUserModifiedProvider,
    setUserModifiedModel,
    isSaving,
    error,
    setError,
    refresh,
    save,
  };
}
