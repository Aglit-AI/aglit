import { useState, useCallback, useRef } from 'react';
import { getAglitRouteTargets, type AglitRouteTarget, type Provider } from '@aglit-ai/types';
import { typedApi } from '@/api/desktop-api';
import { ProviderSetupStatus, fetchProviderSetupStatus } from '@/utils/setupChecks';
import { DEFAULT_MODEL_SELECTION, providerSupportsVision } from '@/utils/providerSettings';

export function useProviderSetup(initial?: ProviderSetupStatus | null) {
  const [status, setStatus] = useState<ProviderSetupStatus | null>(initial ?? null);
  const [providerSelection, setProviderSelectionState] = useState<Provider | null>(
    initial?.providerSettings?.chatProvider ?? null
  );
  const [providerModelInput, setProviderModelInput] = useState(
    initial?.providerSettings?.chatModel ?? DEFAULT_MODEL_SELECTION
  );
  const [visionProviderSelection, setVisionProviderSelectionState] = useState<Provider | null>(
    initial?.providerSettings?.visionProvider ?? null
  );
  const [aglitRouteTargets, setAglitRouteTargetsState] = useState<AglitRouteTarget[]>(
    getAglitRouteTargets(initial?.providerSettings ?? null)
  );
  const [visionProviderModelInput, setVisionProviderModelInput] = useState(
    initial?.providerSettings?.visionModel ?? DEFAULT_MODEL_SELECTION
  );
  const [userModifiedProvider, setUserModifiedProviderState] = useState(false);
  const [userModifiedModel, setUserModifiedModelState] = useState(false);
  const [userModifiedVisionProvider, setUserModifiedVisionProviderState] = useState(false);
  const [userModifiedVisionModel, setUserModifiedVisionModelState] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const providerSelectionRef = useRef<Provider | null>(providerSelection);
  const visionProviderSelectionRef = useRef<Provider | null>(visionProviderSelection);
  const aglitRouteTargetsRef = useRef<AglitRouteTarget[]>(aglitRouteTargets);
  const userModifiedProviderRef = useRef(userModifiedProvider);
  const userModifiedModelRef = useRef(userModifiedModel);
  const userModifiedVisionProviderRef = useRef(userModifiedVisionProvider);
  const userModifiedVisionModelRef = useRef(userModifiedVisionModel);

  const setProviderSelection = useCallback((next: Provider | null) => {
    providerSelectionRef.current = next;
    setProviderSelectionState(next);
  }, []);

  const setVisionProviderSelection = useCallback((next: Provider | null) => {
    visionProviderSelectionRef.current = next;
    setVisionProviderSelectionState(next);
  }, []);

  const setAglitRouteTargets = useCallback((next: AglitRouteTarget[]) => {
    aglitRouteTargetsRef.current = next;
    setAglitRouteTargetsState(next);
  }, []);

  const setUserModifiedProvider = useCallback((next: boolean) => {
    userModifiedProviderRef.current = next;
    setUserModifiedProviderState(next);
  }, []);

  const setUserModifiedModel = useCallback((next: boolean) => {
    userModifiedModelRef.current = next;
    setUserModifiedModelState(next);
  }, []);

  const setUserModifiedVisionProvider = useCallback((next: boolean) => {
    userModifiedVisionProviderRef.current = next;
    setUserModifiedVisionProviderState(next);
  }, []);

  const setUserModifiedVisionModel = useCallback((next: boolean) => {
    userModifiedVisionModelRef.current = next;
    setUserModifiedVisionModelState(next);
  }, []);

  const refresh = useCallback(async () => {
    const previousProvider = providerSelectionRef.current;
    const previousVisionProvider = visionProviderSelectionRef.current;
    const next = await fetchProviderSetupStatus();
    setStatus(next);
    const providerConfigured = Boolean(next.providerConfigured);
    const visionConfigured = Boolean(next.visionProviderConfigured);
    const nextChatProvider = next.providerSettings?.chatProvider ?? null;
    const nextChatModel = next.providerSettings?.chatModel;
    const nextVisionProvider = next.providerSettings?.visionProvider ?? null;
    const nextVisionModel = next.providerSettings?.visionModel;
    const nextAglitRouteTargets = getAglitRouteTargets(next.providerSettings ?? null);
    if (!userModifiedProviderRef.current) {
      setProviderSelection(providerConfigured ? nextChatProvider : null);
    } else if (nextChatProvider === null && providerSelectionRef.current !== null) {
      // Reset selection when backend is cleared, even if user had modified previously
      setUserModifiedProvider(false);
      setProviderSelection(null);
    }

    if (!userModifiedModelRef.current) {
      const providerChanged =
        Boolean(previousProvider) &&
        Boolean(nextChatProvider) &&
        previousProvider !== nextChatProvider;
      const defaultModel = providerConfigured ? DEFAULT_MODEL_SELECTION : '';
      setProviderModelInput(
        providerChanged ? (defaultModel ?? '') : (nextChatModel ?? defaultModel ?? '')
      );
    } else if (!nextChatModel && providerSelectionRef.current === null) {
      setUserModifiedModel(false);
      setProviderModelInput('');
    }

    if (!userModifiedVisionProviderRef.current) {
      setVisionProviderSelection(
        visionConfigured
          ? (nextVisionProvider ??
              (providerSupportsVision(nextChatProvider) ? nextChatProvider : null))
          : null
      );
    } else if (nextVisionProvider === null && visionProviderSelectionRef.current !== null) {
      setUserModifiedVisionProvider(false);
      setVisionProviderSelection(null);
    }

    if (!userModifiedVisionModelRef.current) {
      const visionProviderChanged =
        Boolean(previousVisionProvider) &&
        Boolean(nextVisionProvider) &&
        previousVisionProvider !== nextVisionProvider;
      const visionDefaultModel = visionConfigured ? DEFAULT_MODEL_SELECTION : '';
      setVisionProviderModelInput(
        visionProviderChanged
          ? (visionDefaultModel ?? '')
          : (nextVisionModel ?? visionDefaultModel ?? '')
      );
    } else if (!nextVisionModel && visionProviderSelectionRef.current === null) {
      setUserModifiedVisionModel(false);
      setVisionProviderModelInput('');
    }
    setAglitRouteTargets(nextAglitRouteTargets);
    return next;
  }, [
    setAglitRouteTargets,
    setProviderSelection,
    setUserModifiedModel,
    setUserModifiedProvider,
    setUserModifiedVisionModel,
    setUserModifiedVisionProvider,
    setVisionProviderSelection,
  ]);

  const save = useCallback(async () => {
    const finalProvider = providerSelection ?? 'gemini';

    setIsSaving(true);
    try {
      const trimmedModel = providerModelInput.trim();
      const trimmedVisionModel = visionProviderModelInput.trim();
      const selectedChatModel = trimmedModel.length > 0 ? trimmedModel : DEFAULT_MODEL_SELECTION;
      const selectedVisionModel =
        trimmedVisionModel.length > 0 ? trimmedVisionModel : DEFAULT_MODEL_SELECTION;
      const previousProvider = status?.providerSettings?.chatProvider;
      const previousModel = status?.providerSettings?.chatModel;
      const previousVisionProvider = status?.providerSettings?.visionProvider;
      const previousVisionModel = status?.providerSettings?.visionModel;
      const providerChanged = Boolean(previousProvider) && previousProvider !== finalProvider;
      const modelUnchangedFromPrevious =
        (previousModel ? previousModel.trim() : '') === selectedChatModel;
      const modelToPersist =
        providerChanged && modelUnchangedFromPrevious ? undefined : selectedChatModel;
      const resolvedVisionProvider =
        visionProviderSelection || (providerSupportsVision(finalProvider) ? finalProvider : null);

      const visionChanged =
        Boolean(previousVisionProvider) &&
        Boolean(resolvedVisionProvider) &&
        previousVisionProvider !== resolvedVisionProvider;
      const visionModelUnchangedFromPrevious =
        (previousVisionModel ? previousVisionModel.trim() : '') === selectedVisionModel;
      const resolvedVisionModel = selectedVisionModel;
      const visionModelToPersist =
        visionChanged && visionModelUnchangedFromPrevious ? undefined : resolvedVisionModel;

      await typedApi.put('/system/user-settings', {
        providerSettings: {
          chatProvider: finalProvider,
          chatModel: modelToPersist,
          visionProvider: resolvedVisionProvider,
          visionModel: visionModelToPersist,
          aglitRouteTargets,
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
  }, [aglitRouteTargets, providerSelection, providerModelInput, refresh, status]);

  return {
    status,
    providerSelection,
    providerModelInput,
    visionProviderSelection,
    aglitRouteTargets,
    visionProviderModelInput,
    setProviderSelection,
    setProviderModelInput,
    setVisionProviderSelection,
    setAglitRouteTargets,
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
