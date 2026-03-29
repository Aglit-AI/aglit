import { useCallback, useEffect, useMemo, useState } from 'react';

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
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

export function useMobileProviderSettings({
  apiBaseUrl,
  hasSession,
  buildAuthHeaders,
  t,
  loadRemoteDevices,
}: {
  apiBaseUrl: string;
  hasSession: boolean;
  buildAuthHeaders: (body?: unknown) => Record<string, string>;
  t: (...args: any[]) => string;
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
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);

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
      const headers = {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(),
      };

      const [settingsResponse, modelsResponse] = await Promise.all([
        publicApiClient.request('/users/me/provider-settings', {}, { headers }),
        publicApiClient.request('/users/me/provider-models', {}, { headers }),
      ]);

      if (!settingsResponse.ok) {
        if (settingsResponse.status === 404 || settingsResponse.status >= 500) {
          setProviderSettingsError(t('webApp.appPortal.errors.desktopNotReachableSettings'));
          return;
        }
        throw new Error(`HTTP ${settingsResponse.status}`);
      }

      const settingsData = await settingsResponse.json();
      if (settingsData.success && settingsData.providerSettings) {
        const ps = settingsData.providerSettings;
        setSelectedProvider(ps.chatProvider || null);
        setModelName(ps.chatModel || '');
        setVisionProvider(ps.visionProvider || null);
        setAglitRouteTargets(getAglitRouteTargets(ps));
        setVisionModelName(ps.visionModel || '');
      }

      if (modelsResponse.ok) {
        const modelsData = await modelsResponse.json();
        if (modelsData.success && modelsData.models) {
          setProviderModels(modelsData.models);
        }
      } else {
        setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
      }
    } catch (error) {
      console.warn('Failed to load provider settings:', error);
      setProviderModels(PROVIDER_MODELS as Record<Provider, ProviderModelInfo[]>);
      setProviderSettingsError(t('webApp.appPortal.errors.unableLoadSettings'));
    } finally {
      setProviderSettingsLoading(false);
    }
  }, [buildAuthHeaders, hasSession, publicApiClient, t]);

  const saveProviderSettings = useCallback(
    async (settings: {
      chatProvider?: Provider | null;
      chatModel?: string;
      visionProvider?: Provider | null;
      visionModel?: string;
      aglitRouteTargets?: AglitRouteTarget[];
    }) => {
      try {
        const providerSettings = {
          chatProvider:
            settings.chatProvider !== undefined ? settings.chatProvider : selectedProvider,
          chatModel: settings.chatModel !== undefined ? settings.chatModel : modelName,
          visionProvider:
            settings.visionProvider !== undefined ? settings.visionProvider : visionProvider,
          visionModel: settings.visionModel !== undefined ? settings.visionModel : visionModelName,
          aglitRouteTargets:
            settings.aglitRouteTargets !== undefined
              ? settings.aglitRouteTargets
              : aglitRouteTargets,
        };

        const response = await publicApiClient.request(
          '/users/me/provider-settings',
          { providerSettings },
          {
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(providerSettings),
            },
          }
        );

        if (!response.ok) {
          console.warn('Failed to save provider settings:', response.status);
          return false;
        }

        const data = await response.json();
        return data.success === true;
      } catch (error) {
        console.warn('Failed to save provider settings:', error);
        return false;
      }
    },
    [
      aglitRouteTargets,
      buildAuthHeaders,
      modelName,
      publicApiClient,
      selectedProvider,
      visionModelName,
      visionProvider,
    ]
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
