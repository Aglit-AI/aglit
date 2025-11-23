import { useState, useCallback } from 'react';
import { Provider } from '@aglit-ai/types';
import api from '@/hooks/api';
import { ProviderSetupStatus, fetchProviderSetupStatus } from '@/utils/setupChecks';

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
    const next = await fetchProviderSetupStatus();
    setStatus(next);
    if (!userModifiedProvider) {
      setProviderSelection(next.provider ?? null);
    }
    if (!userModifiedModel) {
      setProviderModelInput(next.model ?? '');
    }
    return next;
  }, [userModifiedProvider, userModifiedModel]);

  const save = useCallback(async () => {
    if (!providerSelection) {
      setError('Select a provider before saving.');
      return null;
    }

    setIsSaving(true);
    try {
      const trimmedModel = providerModelInput.trim();
      await api.call({
        method: 'PUT',
        path: '/system/user-settings',
        body: {
          llmProvider: providerSelection,
          model: trimmedModel.length > 0 ? trimmedModel : null,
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
  }, [providerSelection, providerModelInput, refresh]);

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
