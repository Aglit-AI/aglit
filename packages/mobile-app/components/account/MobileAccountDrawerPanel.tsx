import { Dimensions, PixelRatio, useWindowDimensions } from 'react-native';

import { useMobileAccountDrawerStore } from '../../stores/mobile-account-drawer-store';
import { MobileAccountDrawer } from './MobileAccountDrawer';

const isTablet = () => {
  const { width, height } = Dimensions.get('window');
  const screenDiagonalInches = Math.sqrt(width * width + height * height) / PixelRatio.get() / 160;
  return screenDiagonalInches >= 7;
};

export function MobileAccountDrawerPanel(props: any) {
  const { width: windowWidth } = useWindowDimensions();
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const {
    closeAccountDrawer,
    styles,
    t,
    userEmail,
    handleSocialLinkPress,
    SocialBrandIconMobile,
    providerSettingsLoading,
    providerSettingsError,
    selectedProvider,
    providerIcons,
    providerOptions,
    providerDisplayLabel,
    showProviderDropdown,
    setShowProviderDropdown,
    handleProviderSelect,
    modelName,
    chatModels,
    showModelDropdown,
    setShowModelDropdown,
    handleModelSelect,
    showVisionProviderSettings,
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
    computerMetricsLoading,
    computerMetrics,
    computerMetricCards,
    isEmergencyKillInFlight,
    confirmEmergencyKillSwitch,
    showProviderShortcuts,
    shortcutAgents,
    buildQuickLaunchUrl,
    DEFAULT_VOICE_CHAT_MODE,
    DEFAULT_TEXT_CHAT_MODE,
    VoiceBarsIcon,
    openShortcutUrl,
    showLanguageDropdown,
    setShowLanguageDropdown,
    languagePreference,
    handleLanguageChange,
    isAglitEmployee,
    spoofEmail,
    spoofEmailInput,
    setSpoofEmailInput,
    applySpoofing,
    stopSpoofing,
    isClearingSessionData,
    confirmClearSessionData,
    isDeletingAccount,
    confirmDeleteAccount,
    handleAccountSignOut,
  } = props;

  const isTabletDevice = isTablet();
  const drawerWidth = Math.min(
    Math.max(windowWidth - 16, windowWidth * (isTabletDevice ? 0.6 : 0.92)),
    isTabletDevice ? 400 : 360
  );

  return (
    <MobileAccountDrawer
      visible={showAccountDrawer}
      onClose={closeAccountDrawer}
      drawerWidth={drawerWidth}
      styles={styles}
      t={t}
      userEmail={userEmail}
      onSocialLinkPress={handleSocialLinkPress}
      SocialBrandIconComponent={SocialBrandIconMobile}
      providerSettingsLoading={providerSettingsLoading}
      providerSettingsError={providerSettingsError}
      selectedProvider={selectedProvider}
      providerIcons={providerIcons}
      providerOptions={providerOptions}
      providerDisplayLabel={providerDisplayLabel}
      showProviderDropdown={showProviderDropdown}
      setShowProviderDropdown={setShowProviderDropdown}
      onProviderSelect={handleProviderSelect}
      modelName={modelName}
      chatModels={chatModels}
      showModelDropdown={showModelDropdown}
      setShowModelDropdown={setShowModelDropdown}
      onModelSelect={handleModelSelect}
      showVisionProviderSettings={showVisionProviderSettings}
      visionProvider={visionProvider}
      aglitRouteTargets={aglitRouteTargets}
      showVisionProviderDropdown={showVisionProviderDropdown}
      setShowVisionProviderDropdown={setShowVisionProviderDropdown}
      onVisionProviderSelect={handleVisionProviderSelect}
      visionModelName={visionModelName}
      visionModels={visionModels}
      showVisionModelDropdown={showVisionModelDropdown}
      setShowVisionModelDropdown={setShowVisionModelDropdown}
      onVisionModelSelect={handleVisionModelSelect}
      onAglitRouteTargetToggle={handleAglitRouteTargetToggle}
      computerMetricsLoading={computerMetricsLoading}
      hasComputerMetrics={Boolean(computerMetrics)}
      computerMetricCards={computerMetricCards}
      isEmergencyKillInFlight={isEmergencyKillInFlight}
      onEmergencyKill={confirmEmergencyKillSwitch}
      showProviderShortcuts={showProviderShortcuts}
      shortcutAgents={shortcutAgents}
      buildQuickLaunchUrl={buildQuickLaunchUrl}
      defaultVoiceChatMode={DEFAULT_VOICE_CHAT_MODE}
      defaultTextChatMode={DEFAULT_TEXT_CHAT_MODE}
      VoiceIconComponent={VoiceBarsIcon}
      onOpenShortcut={openShortcutUrl}
      showLanguageDropdown={showLanguageDropdown}
      setShowLanguageDropdown={setShowLanguageDropdown}
      languagePreference={languagePreference}
      onLanguageChange={handleLanguageChange}
      isAglitEmployee={isAglitEmployee}
      spoofEmail={spoofEmail}
      spoofEmailInput={spoofEmailInput}
      setSpoofEmailInput={setSpoofEmailInput}
      onApplySpoofing={applySpoofing}
      onStopSpoofing={stopSpoofing}
      isClearingSessionData={isClearingSessionData}
      onClearSessionData={confirmClearSessionData}
      isDeletingAccount={isDeletingAccount}
      onDeleteAccount={confirmDeleteAccount}
      onSignOut={handleAccountSignOut}
    />
  );
}
