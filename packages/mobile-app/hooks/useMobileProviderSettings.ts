import { useCallback, useEffect, useState } from 'react';

import {
  PROVIDER_MODELS,
  getAglitRouteTargets,
  type AglitRouteTarget,
  type Provider,
  type ProviderModelInfo,
} from '@aglit-ai/types';

import {
  type LanguagePreference,
  SYSTEM_LANGUAGE,
  getLanguagePreference,
  setLanguagePreference,
} from '../i18n';
import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

export function useMobileProviderSettings({
  hasSession,
  loadRemoteDevices,
}: {
  hasSession: boolean;
  loadRemoteDevices: () => Promise<void> | void;
}) {
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [modelName, setModelName] = useState('');
  const [showProviderDropdown, setShowProviderDropdown] = useState(false);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [visionProvider, setVisionProvider] = useState<Provider | null>(null);
  const [aglitRouteTargets, setAglitRouteTargets] = useState<AglitRouteTarget[]>(
    getAglitRouteTargets(null)
  );
  const [visionModelName, setVisionModelName] = useState('');
  const [showVisionProviderDropdown, setShowVisionProviderDropdown] = useState(false);
  const [showVisionModelDropdown, setShowVisionModelDropdown] = useState(false);
  const [providerModels, setProviderModels] = useState<Record<Provider, ProviderModelInfo[]>>(
    {} as Record<Provider, ProviderModelInfo[]>
  );
  const [providerSettingsLoading, setProviderSettingsLoading] = useState(false);
  const [providerSettingsError, setProviderSettingsError] = useState<string | null>(null);
  const [languagePreference, setLanguagePref] = useState<LanguagePreference>(SYSTEM_LANGUAGE);
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);

  const loadProviderSettings = useCallback(async () => {
    if (!hasSession) {
      setSelectedProvider(null);
      setModelName('');
      setVisionProvider(null);
      setAglitRouteTargets(getAglitRouteTargets(null));
      setVisionModelName('');
      return;
    }

    setProviderSettingsLoading(true);
    setProviderSettingsError(null);

    try {
      setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
    } catch (error) {
      console.warn('Failed to load provider settings:', error);
      setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
    } finally {
      setProviderSettingsLoading(false);
    }
  }, [hasSession]);

  const saveProviderSettings = useCallback(
    async (settings: {
      chatProvider?: Provider | null;
      chatModel?: string;
      visionProvider?: Provider | null;
      visionModel?: string;
      aglitRouteTargets?: AglitRouteTarget[];
    }) => {
      console.warn(
        'Provider settings remote API has been sunset; ignoring save request.',
        settings
      );
      return false;
    },
    []
  );

  useEffect(() => {
    if (showAccountDrawer && hasSession) {
      void loadProviderSettings();
      void loadRemoteDevices();
    }
  }, [hasSession, loadProviderSettings, loadRemoteDevices, showAccountDrawer]);

  useEffect(() => {
    if (showAccountDrawer) {
      void getLanguagePreference().then(setLanguagePref);
    }
  }, [showAccountDrawer]);

  const handleLanguageChange = useCallback(async (newPref: LanguagePreference) => {
    try {
      await setLanguagePreference(newPref);
      setLanguagePref(newPref);
      setShowLanguageDropdown(false);
    } catch (error) {
      console.error('[Language] Failed to change language:', error);
    }
  }, []);

  const handleProviderSelect = useCallback(
    async (provider: Provider) => {
      setSelectedProvider(provider);
      setShowProviderDropdown(false);
      setModelName('');
      await saveProviderSettings({ chatProvider: provider, chatModel: '' });
    },
    [saveProviderSettings]
  );

  const handleModelSelect = useCallback(
    async (modelId: string) => {
      setModelName(modelId);
      setShowModelDropdown(false);
      await saveProviderSettings({ chatModel: modelId });
    },
    [saveProviderSettings]
  );

  const handleVisionProviderSelect = useCallback(
    async (provider: Provider) => {
      setVisionProvider(provider);
      setShowVisionProviderDropdown(false);
      setVisionModelName('');
      await saveProviderSettings({ visionProvider: provider, visionModel: '' });
    },
    [saveProviderSettings]
  );

  const handleVisionModelSelect = useCallback(
    async (modelId: string) => {
      setVisionModelName(modelId);
      setShowVisionModelDropdown(false);
      await saveProviderSettings({ visionModel: modelId });
    },
    [saveProviderSettings]
  );

  const handleAglitRouteTargetToggle = useCallback(
    async (target: AglitRouteTarget) => {
      const nextTargets = aglitRouteTargets.includes(target)
        ? aglitRouteTargets.filter(candidate => candidate !== target)
        : [...aglitRouteTargets, target];
      if (nextTargets.length === 0) {
        return;
      }
      setAglitRouteTargets(nextTargets);
      await saveProviderSettings({ aglitRouteTargets: nextTargets });
    },
    [aglitRouteTargets, saveProviderSettings]
  );

  const chatModels = selectedProvider ? providerModels[selectedProvider] || [] : [];
  const visionModels = visionProvider
    ? (providerModels[visionProvider] || []).filter(model => model.supportsVision)
    : [];

  useEffect(() => {
    setAccountSettingsDrawerState({
      providerSettingsLoading,
      providerSettingsError,
      selectedProvider,
      showProviderDropdown,
      setShowProviderDropdown,
      handleProviderSelect,
      modelName,
      chatModels,
      showModelDropdown,
      setShowModelDropdown,
      handleModelSelect,
      visionProvider,
      aglitRouteTargets,
      showVisionProviderDropdown,
      setShowVisionProviderDropdown,
      handleVisionProviderSelect,
      visionModelName,
      visionModels,
      showVisionModelDropdown,
      setShowVisionModelDropdown,
      handleVisionModelSelect,
      handleAglitRouteTargetToggle,
      showLanguageDropdown,
      setShowLanguageDropdown,
      languagePreference,
      handleLanguageChange,
    });
  }, [
    aglitRouteTargets,
    chatModels,
    handleAglitRouteTargetToggle,
    handleLanguageChange,
    handleModelSelect,
    handleProviderSelect,
    handleVisionModelSelect,
    handleVisionProviderSelect,
    languagePreference,
    modelName,
    providerSettingsError,
    providerSettingsLoading,
    selectedProvider,
    setAccountSettingsDrawerState,
    setShowLanguageDropdown,
    setShowModelDropdown,
    setShowProviderDropdown,
    setShowVisionModelDropdown,
    setShowVisionProviderDropdown,
    showLanguageDropdown,
    showModelDropdown,
    showProviderDropdown,
    showVisionModelDropdown,
    showVisionProviderDropdown,
    visionModelName,
    visionModels,
    visionProvider,
  ]);

  return {
    selectedProvider,
    modelName,
    showProviderDropdown,
    setShowProviderDropdown,
    showModelDropdown,
    setShowModelDropdown,
    visionProvider,
    aglitRouteTargets,
    visionModelName,
    showVisionProviderDropdown,
    setShowVisionProviderDropdown,
    showVisionModelDropdown,
    setShowVisionModelDropdown,
    providerSettingsLoading,
    providerSettingsError,
    languagePreference,
    showLanguageDropdown,
    setShowLanguageDropdown,
    chatModels,
    visionModels,
    handleLanguageChange,
    handleProviderSelect,
    handleModelSelect,
    handleVisionProviderSelect,
    handleVisionModelSelect,
    handleAglitRouteTargetToggle,
  };
}
