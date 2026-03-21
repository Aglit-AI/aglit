import { useEffect, type ComponentType } from 'react';

import type { AglitRouteTarget, Provider, ProviderModelInfo, SocialLinkKey } from '@aglit-ai/types';

import type { LanguagePreference, TypedTFunction } from '../../i18n';
import { useMobileAccountDrawerStore } from '../../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../../stores/mobile-account-settings-drawer-store';

export type UseAccountSettingsDrawerStoreProps = {
  shell: {
    closeAccountDrawer: () => void;
    windowWidth: number;
    isTablet: () => boolean;
    styles: unknown;
    t: TypedTFunction;
    userEmail: string | null;
  };
  social: {
    handleSocialLinkPress: (key: string, url: string) => void;
    SocialBrandIconMobile: ComponentType<{ linkKey: SocialLinkKey; size?: number; color?: string }>;
  };
  providers: {
    providerSettingsLoading: boolean;
    providerSettingsError: string | null;
    selectedProvider: Provider | null;
    providerIcons: Record<string, unknown>;
    providerOptions: Provider[];
    providerDisplayLabel: (provider: Provider) => string;
    showProviderDropdown: boolean;
    setShowProviderDropdown: (value: boolean) => void;
    handleProviderSelect: (provider: Provider) => Promise<void>;
    modelName: string | null;
    chatModels: ProviderModelInfo[];
    showModelDropdown: boolean;
    setShowModelDropdown: (value: boolean) => void;
    handleModelSelect: (model: string) => void;
    showVisionProviderSettings: boolean;
    visionProvider: Provider | null;
    aglitRouteTargets: AglitRouteTarget[];
    showVisionProviderDropdown: boolean;
    setShowVisionProviderDropdown: (value: boolean) => void;
    handleVisionProviderSelect: (provider: Provider) => Promise<void>;
    visionModelName: string | null;
    visionModels: ProviderModelInfo[];
    showVisionModelDropdown: boolean;
    setShowVisionModelDropdown: (value: boolean) => void;
    handleVisionModelSelect: (model: string) => void;
    handleAglitRouteTargetToggle: (provider: AglitRouteTarget) => Promise<void>;
  };
  metrics: {
    computerMetricsLoading: boolean;
    computerMetrics: unknown;
    computerMetricCards: unknown[];
    isEmergencyKillInFlight: boolean;
    confirmEmergencyKillSwitch: () => void;
  };
  shortcuts: {
    showProviderShortcuts: boolean;
    shortcutAgents: unknown[];
    buildQuickLaunchUrl: (agentId: string, mode: 'voice' | 'text') => string;
    DEFAULT_VOICE_CHAT_MODE: string;
    DEFAULT_TEXT_CHAT_MODE: string;
    VoiceBarsIcon: ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
    openShortcutUrl: (url: string) => void;
  };
  languageAndAccount: {
    showLanguageDropdown: boolean;
    setShowLanguageDropdown: (value: boolean) => void;
    languagePreference: LanguagePreference;
    handleLanguageChange: (value: LanguagePreference) => Promise<void>;
    isClearingSessionData: boolean;
    confirmClearSessionData: () => void;
    isDeletingAccount: boolean;
    confirmDeleteAccount: () => void;
    handleAccountSignOut: () => void;
  };
};

export type AccountSettingsDrawerViewState = {
  showAccountDrawer: boolean;
  closeAccountDrawer: () => void;
  windowWidth: number;
  isTablet: () => boolean;
  styles: unknown;
  t: TypedTFunction;
  userEmail: string | null;
  handleSocialLinkPress: (key: string, url: string) => void;
  SocialBrandIconMobile: ComponentType<{ linkKey: SocialLinkKey; size?: number; color?: string }>;
  providerSettingsLoading: boolean;
  providerSettingsError: string | null;
  selectedProvider: Provider | null;
  providerIcons: Record<string, unknown>;
  providerOptions: Provider[];
  providerDisplayLabel: (provider: Provider) => string;
  showProviderDropdown: boolean;
  setShowProviderDropdown: (value: boolean) => void;
  handleProviderSelect: (provider: Provider) => Promise<void>;
  modelName: string | null;
  chatModels: ProviderModelInfo[];
  showModelDropdown: boolean;
  setShowModelDropdown: (value: boolean) => void;
  handleModelSelect: (model: string) => void;
  showVisionProviderSettings: boolean;
  visionProvider: Provider | null;
  aglitRouteTargets: AglitRouteTarget[];
  showVisionProviderDropdown: boolean;
  setShowVisionProviderDropdown: (value: boolean) => void;
  handleVisionProviderSelect: (provider: Provider) => Promise<void>;
  visionModelName: string | null;
  visionModels: ProviderModelInfo[];
  showVisionModelDropdown: boolean;
  setShowVisionModelDropdown: (value: boolean) => void;
  handleVisionModelSelect: (model: string) => void;
  handleAglitRouteTargetToggle: (provider: AglitRouteTarget) => Promise<void>;
  computerMetricsLoading: boolean;
  computerMetrics: unknown;
  computerMetricCards: unknown[];
  isEmergencyKillInFlight: boolean;
  confirmEmergencyKillSwitch: () => void;
  showProviderShortcuts: boolean;
  shortcutAgents: unknown[];
  buildQuickLaunchUrl: (agentId: string, mode: 'voice' | 'text') => string;
  DEFAULT_VOICE_CHAT_MODE: string;
  DEFAULT_TEXT_CHAT_MODE: string;
  VoiceBarsIcon: ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
  openShortcutUrl: (url: string) => void;
  showLanguageDropdown: boolean;
  setShowLanguageDropdown: (value: boolean) => void;
  languagePreference: LanguagePreference;
  handleLanguageChange: (value: LanguagePreference) => Promise<void>;
  isClearingSessionData: boolean;
  confirmClearSessionData: () => void;
  isDeletingAccount: boolean;
  confirmDeleteAccount: () => void;
  handleAccountSignOut: () => void;
};

export function useAccountSettingsDrawerStore(props: UseAccountSettingsDrawerStoreProps): void {
  const { shell, social, providers, metrics, shortcuts, languageAndAccount } = props;
  const setDrawerState = useMobileAccountSettingsDrawerStore(state => state.setDrawerState);
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);

  useEffect(() => {
    const nextState: AccountSettingsDrawerViewState = {
      showAccountDrawer,
      closeAccountDrawer: shell.closeAccountDrawer,
      windowWidth: shell.windowWidth,
      isTablet: shell.isTablet,
      styles: shell.styles,
      t: shell.t,
      userEmail: shell.userEmail,
      handleSocialLinkPress: social.handleSocialLinkPress,
      SocialBrandIconMobile: social.SocialBrandIconMobile,
      providerSettingsLoading: providers.providerSettingsLoading,
      providerSettingsError: providers.providerSettingsError,
      selectedProvider: providers.selectedProvider,
      providerIcons: providers.providerIcons,
      providerOptions: providers.providerOptions,
      providerDisplayLabel: providers.providerDisplayLabel,
      showProviderDropdown: providers.showProviderDropdown,
      setShowProviderDropdown: providers.setShowProviderDropdown,
      handleProviderSelect: providers.handleProviderSelect,
      modelName: providers.modelName,
      chatModels: providers.chatModels,
      showModelDropdown: providers.showModelDropdown,
      setShowModelDropdown: providers.setShowModelDropdown,
      handleModelSelect: providers.handleModelSelect,
      showVisionProviderSettings: providers.showVisionProviderSettings,
      visionProvider: providers.visionProvider,
      aglitRouteTargets: providers.aglitRouteTargets,
      showVisionProviderDropdown: providers.showVisionProviderDropdown,
      setShowVisionProviderDropdown: providers.setShowVisionProviderDropdown,
      handleVisionProviderSelect: providers.handleVisionProviderSelect,
      visionModelName: providers.visionModelName,
      visionModels: providers.visionModels,
      showVisionModelDropdown: providers.showVisionModelDropdown,
      setShowVisionModelDropdown: providers.setShowVisionModelDropdown,
      handleVisionModelSelect: providers.handleVisionModelSelect,
      handleAglitRouteTargetToggle: providers.handleAglitRouteTargetToggle,
      computerMetricsLoading: metrics.computerMetricsLoading,
      computerMetrics: metrics.computerMetrics,
      computerMetricCards: metrics.computerMetricCards,
      isEmergencyKillInFlight: metrics.isEmergencyKillInFlight,
      confirmEmergencyKillSwitch: metrics.confirmEmergencyKillSwitch,
      showProviderShortcuts: shortcuts.showProviderShortcuts,
      shortcutAgents: shortcuts.shortcutAgents,
      buildQuickLaunchUrl: shortcuts.buildQuickLaunchUrl,
      DEFAULT_VOICE_CHAT_MODE: shortcuts.DEFAULT_VOICE_CHAT_MODE,
      DEFAULT_TEXT_CHAT_MODE: shortcuts.DEFAULT_TEXT_CHAT_MODE,
      VoiceBarsIcon: shortcuts.VoiceBarsIcon,
      openShortcutUrl: shortcuts.openShortcutUrl,
      showLanguageDropdown: languageAndAccount.showLanguageDropdown,
      setShowLanguageDropdown: languageAndAccount.setShowLanguageDropdown,
      languagePreference: languageAndAccount.languagePreference,
      handleLanguageChange: languageAndAccount.handleLanguageChange,
      isClearingSessionData: languageAndAccount.isClearingSessionData,
      confirmClearSessionData: languageAndAccount.confirmClearSessionData,
      isDeletingAccount: languageAndAccount.isDeletingAccount,
      confirmDeleteAccount: languageAndAccount.confirmDeleteAccount,
      handleAccountSignOut: languageAndAccount.handleAccountSignOut,
    };
    setDrawerState(nextState);
  }, [
    languageAndAccount,
    metrics,
    providers,
    setDrawerState,
    shell,
    shortcuts,
    showAccountDrawer,
    social,
  ]);
}
