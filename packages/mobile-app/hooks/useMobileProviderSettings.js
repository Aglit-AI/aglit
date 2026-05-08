import { useCallback, useEffect, useState } from 'react';

import { PROVIDER_MODELS, getAglitRouteTargets } from '@aglit-ai/types';

import { SYSTEM_LANGUAGE, getLanguagePreference, setLanguagePreference } from '../i18n';
import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

export function useMobileProviderSettings({ hasSession, loadRemoteDevices }) {
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const [selectedProvider, setSelectedProvider] = useState(null);
  const [modelName, setModelName] = useState('');
  const [showProviderDropdown, setShowProviderDropdown] = useState(false);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [visionProvider, setVisionProvider] = useState(null);
  const [aglitRouteTargets, setAglitRouteTargets] = useState(getAglitRouteTargets(null));
  const [visionModelName, setVisionModelName] = useState('');
  const [showVisionProviderDropdown, setShowVisionProviderDropdown] = useState(false);
  const [showVisionModelDropdown, setShowVisionModelDropdown] = useState(false);
  const [providerModels, setProviderModels] = useState({});
  const [providerSettingsLoading, setProviderSettingsLoading] = useState(false);
  const [providerSettingsError, setProviderSettingsError] = useState(null);
  const [languagePreference, setLanguagePref] = useState(SYSTEM_LANGUAGE);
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
      setProviderModels(PROVIDER_MODELS);
    } catch (error) {
      console.warn('Failed to load provider settings:', error);
      setProviderModels(PROVIDER_MODELS);
    } finally {
      setProviderSettingsLoading(false);
    }
  }, [hasSession]);
  const saveProviderSettings = useCallback(async settings => {
    console.warn('Provider settings remote API has been sunset; ignoring save request.', settings);
    return false;
  }, []);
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
  const handleLanguageChange = useCallback(async newPref => {
    try {
      await setLanguagePreference(newPref);
      setLanguagePref(newPref);
      setShowLanguageDropdown(false);
    } catch (error) {
      console.error('[Language] Failed to change language:', error);
    }
  }, []);
  const handleProviderSelect = useCallback(
    async provider => {
      setSelectedProvider(provider);
      setShowProviderDropdown(false);
      setModelName('');
      await saveProviderSettings({ chatProvider: provider, chatModel: '' });
    },
    [saveProviderSettings]
  );
  const handleModelSelect = useCallback(
    async modelId => {
      setModelName(modelId);
      setShowModelDropdown(false);
      await saveProviderSettings({ chatModel: modelId });
    },
    [saveProviderSettings]
  );
  const handleVisionProviderSelect = useCallback(
    async provider => {
      setVisionProvider(provider);
      setShowVisionProviderDropdown(false);
      setVisionModelName('');
      await saveProviderSettings({ visionProvider: provider, visionModel: '' });
    },
    [saveProviderSettings]
  );
  const handleVisionModelSelect = useCallback(
    async modelId => {
      setVisionModelName(modelId);
      setShowVisionModelDropdown(false);
      await saveProviderSettings({ visionModel: modelId });
    },
    [saveProviderSettings]
  );
  const handleAglitRouteTargetToggle = useCallback(
    async target => {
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
