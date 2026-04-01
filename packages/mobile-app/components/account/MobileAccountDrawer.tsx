import {
  ActivityIndicator,
  Image,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { SOCIAL_LINKS } from '@aglit-ai/types';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Globe,
  Hash,
  LogOut,
  MessageSquare,
  Settings,
  UserCircle2,
  X,
} from 'lucide-react-native';

import { LANGUAGE_METADATA, SYSTEM_LANGUAGE, getDeviceLanguage } from '../../i18n';
import { MobileSlideOver } from '../layout/MobileSlideOver';

export function MobileAccountDrawer(props: any) {
  const {
    visible,
    onClose,
    drawerWidth,
    styles,
    t,
    userEmail,
    onSocialLinkPress,
    SocialBrandIconComponent,
    providerSettingsLoading,
    providerSettingsError,
    selectedProvider,
    providerIcons,
    providerOptions,
    providerDisplayLabel,
    showProviderDropdown,
    setShowProviderDropdown,
    onProviderSelect,
    modelName,
    chatModels,
    showModelDropdown,
    setShowModelDropdown,
    onModelSelect,
    showVisionProviderSettings,
    visionProvider,
    aglitRouteTargets,
    showVisionProviderDropdown,
    setShowVisionProviderDropdown,
    onVisionProviderSelect,
    visionModelName,
    visionModels,
    showVisionModelDropdown,
    setShowVisionModelDropdown,
    onVisionModelSelect,
    onAglitRouteTargetToggle,
    computerMetricsLoading,
    hasComputerMetrics,
    computerMetricCards,
    isEmergencyKillInFlight,
    onEmergencyKill,
    showProviderShortcuts,
    shortcutAgents,
    buildQuickLaunchUrl,
    defaultVoiceChatMode,
    defaultTextChatMode,
    VoiceIconComponent,
    onOpenShortcut,
    showLanguageDropdown,
    setShowLanguageDropdown,
    languagePreference,
    onLanguageChange,
    isAglitEmployee,
    spoofEmail,
    spoofEmailInput,
    setSpoofEmailInput,
    onApplySpoofing,
    onStopSpoofing,
    isClearingSessionData,
    onClearSessionData,
    isDeletingAccount,
    onDeleteAccount,
    onSignOut,
  } = props;

  return (
    <MobileSlideOver
      visible={visible}
      onClose={onClose}
      side="right"
      width={drawerWidth}
      panelBaseStyle={styles.slideOverPanelBase}
      scrimStyle={styles.slideOverScrim}
    >
      <View style={[styles.accountDrawerContainer, { width: drawerWidth, maxWidth: drawerWidth }]}>
        <View style={styles.accountDrawerHeader}>
          <Text style={styles.accountDrawerTitle}>{t('common.nav.profile')}</Text>
          <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
            <X size={22} color="#94a3b8" strokeWidth={2.2} />
          </TouchableOpacity>
        </View>
        <ScrollView
          style={styles.accountDrawerScrollView}
          contentContainerStyle={styles.accountDrawerScrollContent}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.drawerAccountCard}>
            <View style={styles.userBadgeRow}>
              <View style={styles.userBadge}>
                <UserCircle2 size={28} color="#38bdf8" strokeWidth={2.2} />
                <View style={styles.userBadgeText}>
                  <Text style={styles.userBadgeLabel} numberOfLines={1} ellipsizeMode="middle">
                    {userEmail || t('common.auth.signInWithGoogle')}
                  </Text>
                </View>
              </View>
            </View>

            <View style={styles.socialLinksRow}>
              {SOCIAL_LINKS.map(link => (
                <TouchableOpacity
                  key={link.key}
                  style={styles.socialIconButton}
                  onPress={() => onSocialLinkPress(link.key, link.url)}
                  accessibilityRole="button"
                  accessibilityLabel={link.label}
                >
                  <SocialBrandIconComponent linkKey={link.key} />
                </TouchableOpacity>
              ))}
            </View>

            {isAglitEmployee ? (
              <View style={styles.spoofDevSection}>
                <View style={styles.spoofDevHeader}>
                  <AlertTriangle size={16} color="#a16207" strokeWidth={2.2} />
                  <Text style={styles.spoofDevTitle}>Employee spoofing</Text>
                </View>
                <Text style={styles.spoofDevDescription}>
                  Spoof the mobile container as another user for testing. This only appears for
                  `@aglit.ai` accounts.
                </Text>
                <TextInput
                  value={spoofEmailInput}
                  onChangeText={setSpoofEmailInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  placeholder="allen@aglit.ai"
                  placeholderTextColor="rgba(120,53,15,0.55)"
                  style={styles.spoofDevInput}
                />
                <View style={styles.spoofDevActions}>
                  <TouchableOpacity style={styles.spoofApplyButton} onPress={onApplySpoofing}>
                    <Text style={styles.spoofApplyButtonText}>
                      {spoofEmail ? 'Update spoofing' : 'Start spoofing'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.spoofStopButton,
                      !spoofEmail && styles.spoofStopButtonDisabled,
                    ]}
                    onPress={onStopSpoofing}
                    disabled={!spoofEmail}
                  >
                    <Text style={styles.spoofStopButtonText}>Stop spoofing</Text>
                  </TouchableOpacity>
                </View>
                {spoofEmail ? (
                  <Text style={styles.spoofDevActiveLabel}>Currently spoofing {spoofEmail}</Text>
                ) : null}
              </View>
            ) : null}

            <View style={styles.providerSettingsSection}>
              <View style={styles.providerSettingsHeader}>
                <Settings size={16} color="#38bdf8" strokeWidth={2.2} />
                <Text style={styles.providerSettingsTitle}>{t('webApp.providerApi')}</Text>
                {providerSettingsLoading ? (
                  <Text style={styles.providerLoadingText}>{t('common.status.loading')}</Text>
                ) : null}
              </View>
              <Text style={styles.providerSettingsDescription}>
                {t('webApp.appPortal.providerDescription')}
              </Text>

              {providerSettingsError ? (
                <Text style={styles.providerErrorText}>{providerSettingsError}</Text>
              ) : null}

              <Text style={styles.providerSectionLabel}>{t('settings.chatAi')}</Text>

              <View style={styles.providerFieldContainer}>
                <Text style={styles.providerFieldLabel}>{t('webApp.provider')}</Text>
                <TouchableOpacity
                  style={[
                    styles.providerDropdownButton,
                    providerSettingsLoading && styles.providerDisabled,
                  ]}
                  onPress={() =>
                    !providerSettingsLoading && setShowProviderDropdown(!showProviderDropdown)
                  }
                  disabled={providerSettingsLoading}
                >
                  <View style={styles.providerDropdownContent}>
                    {selectedProvider ? (
                      <Image source={providerIcons[selectedProvider]} style={styles.providerIcon} />
                    ) : null}
                    <Text style={styles.providerDropdownText}>
                      {selectedProvider
                        ? providerDisplayLabel(selectedProvider)
                        : t('webApp.appPortal.selectProvider')}
                    </Text>
                  </View>
                  <ChevronDown
                    size={16}
                    color="#94a3b8"
                    style={{ transform: [{ rotate: showProviderDropdown ? '180deg' : '0deg' }] }}
                  />
                </TouchableOpacity>
                {showProviderDropdown ? (
                  <View style={styles.providerDropdownMenu}>
                    {providerOptions.map((provider: any) => (
                      <TouchableOpacity
                        key={provider}
                        style={styles.providerDropdownItem}
                        onPress={() => onProviderSelect(provider)}
                      >
                        <View style={styles.providerDropdownContent}>
                          <Image source={providerIcons[provider]} style={styles.providerIcon} />
                          <Text style={styles.providerDropdownItemText}>
                            {providerDisplayLabel(provider)}
                          </Text>
                        </View>
                        {selectedProvider === provider ? (
                          <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                        ) : null}
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : null}
              </View>

              <View style={styles.providerFieldContainer}>
                <Text style={styles.providerFieldLabel}>{t('webApp.model')}</Text>
                <TouchableOpacity
                  style={[
                    styles.providerDropdownButton,
                    (providerSettingsLoading || !selectedProvider) && styles.providerDisabled,
                  ]}
                  onPress={() =>
                    !providerSettingsLoading &&
                    selectedProvider &&
                    setShowModelDropdown(!showModelDropdown)
                  }
                  disabled={providerSettingsLoading || !selectedProvider}
                >
                  <Text style={styles.providerDropdownText}>
                    {modelName
                      ? chatModels.find((model: any) => model.id === modelName)?.name || modelName
                      : t('webApp.appPortal.selectModel')}
                  </Text>
                  <ChevronDown
                    size={16}
                    color="#94a3b8"
                    style={{ transform: [{ rotate: showModelDropdown ? '180deg' : '0deg' }] }}
                  />
                </TouchableOpacity>
                {showModelDropdown && chatModels.length > 0 ? (
                  <View style={styles.providerDropdownMenu}>
                    {chatModels.map((model: any) => (
                      <TouchableOpacity
                        key={model.id}
                        style={styles.providerDropdownItem}
                        onPress={() => onModelSelect(model.id)}
                      >
                        <Text style={styles.providerDropdownItemText}>{model.name}</Text>
                        {modelName === model.id ? (
                          <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                        ) : null}
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : null}
              </View>

              {selectedProvider === 'aglit' ? (
                <View style={styles.providerFieldContainer}>
                  <Text style={styles.providerFieldLabel}>Aglit route targets</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {(['claude', 'codex', 'gemini', 'copilot', 'qwen', 'ollama'] as const).map(
                      provider => {
                        const enabled = aglitRouteTargets?.includes(provider) === true;
                        return (
                          <TouchableOpacity
                            key={provider}
                            style={[
                              styles.providerDropdownButton,
                              {
                                width: '48%',
                                borderColor: enabled ? '#38bdf8' : '#334155',
                                backgroundColor: enabled ? 'rgba(56,189,248,0.12)' : '#0f172a',
                              },
                            ]}
                            onPress={() => onAglitRouteTargetToggle(provider)}
                          >
                            <Text style={styles.providerDropdownText}>
                              {providerDisplayLabel(provider)}
                            </Text>
                            {enabled ? <Check size={16} color="#38bdf8" strokeWidth={2.2} /> : null}
                          </TouchableOpacity>
                        );
                      }
                    )}
                  </View>
                </View>
              ) : null}

              {showVisionProviderSettings ? (
                <>
                  <Text style={styles.providerSectionLabel}>{t('settings.visionAi')}</Text>

                  <View style={styles.providerFieldContainer}>
                    <Text style={styles.providerFieldLabel}>{t('webApp.provider')}</Text>
                    <TouchableOpacity
                      style={[
                        styles.providerDropdownButton,
                        providerSettingsLoading && styles.providerDisabled,
                      ]}
                      onPress={() =>
                        !providerSettingsLoading &&
                        setShowVisionProviderDropdown(!showVisionProviderDropdown)
                      }
                      disabled={providerSettingsLoading}
                    >
                      <View style={styles.providerDropdownContent}>
                        {visionProvider ? (
                          <Image
                            source={providerIcons[visionProvider]}
                            style={styles.providerIcon}
                          />
                        ) : null}
                        <Text style={styles.providerDropdownText}>
                          {visionProvider
                            ? providerDisplayLabel(visionProvider)
                            : t('webApp.appPortal.selectProvider')}
                        </Text>
                      </View>
                      <ChevronDown
                        size={16}
                        color="#94a3b8"
                        style={{
                          transform: [{ rotate: showVisionProviderDropdown ? '180deg' : '0deg' }],
                        }}
                      />
                    </TouchableOpacity>
                    {showVisionProviderDropdown ? (
                      <View style={styles.providerDropdownMenu}>
                        {providerOptions.map((provider: any) => (
                          <TouchableOpacity
                            key={provider}
                            style={styles.providerDropdownItem}
                            onPress={() => onVisionProviderSelect(provider)}
                          >
                            <View style={styles.providerDropdownContent}>
                              <Image source={providerIcons[provider]} style={styles.providerIcon} />
                              <Text style={styles.providerDropdownItemText}>
                                {providerDisplayLabel(provider)}
                              </Text>
                            </View>
                            {visionProvider === provider ? (
                              <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                            ) : null}
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.providerFieldContainer}>
                    <Text style={styles.providerFieldLabel}>{t('webApp.model')}</Text>
                    <TouchableOpacity
                      style={[
                        styles.providerDropdownButton,
                        (providerSettingsLoading || !visionProvider) && styles.providerDisabled,
                      ]}
                      onPress={() =>
                        !providerSettingsLoading &&
                        visionProvider &&
                        setShowVisionModelDropdown(!showVisionModelDropdown)
                      }
                      disabled={providerSettingsLoading || !visionProvider}
                    >
                      <Text style={styles.providerDropdownText}>
                        {visionModelName
                          ? visionModels.find((model: any) => model.id === visionModelName)?.name ||
                            visionModelName
                          : t('webApp.appPortal.selectModel')}
                      </Text>
                      <ChevronDown
                        size={16}
                        color="#94a3b8"
                        style={{
                          transform: [{ rotate: showVisionModelDropdown ? '180deg' : '0deg' }],
                        }}
                      />
                    </TouchableOpacity>
                    {showVisionModelDropdown && visionModels.length > 0 ? (
                      <View style={styles.providerDropdownMenu}>
                        {visionModels.map((model: any) => (
                          <TouchableOpacity
                            key={model.id}
                            style={styles.providerDropdownItem}
                            onPress={() => onVisionModelSelect(model.id)}
                          >
                            <Text style={styles.providerDropdownItemText}>{model.name}</Text>
                            {visionModelName === model.id ? (
                              <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                            ) : null}
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : null}
                  </View>
                </>
              ) : null}
            </View>

            <View style={styles.providerSettingsSection}>
              <View style={styles.providerSettingsHeader}>
                <Hash size={16} color="#38bdf8" strokeWidth={2.2} />
                <Text style={styles.providerSettingsTitle}>
                  {t('mobileApp.account.computerMetrics')}
                </Text>
                {computerMetricsLoading && !hasComputerMetrics ? (
                  <Text style={styles.providerLoadingText}>{t('common.status.loading')}</Text>
                ) : null}
              </View>
              <Text style={styles.providerMetricsSubtitle}>
                {t('mobileApp.account.computerMetricsDescription')}
              </Text>
              <View style={styles.metricsColumn}>
                {computerMetricCards.map((metric: any) => {
                  const Icon = metric.icon;
                  return (
                    <View key={metric.key} style={styles.metricsCard}>
                      <View style={styles.metricsCardHeader}>
                        <Icon size={15} color="#7dd3fc" strokeWidth={2.2} />
                        <Text style={styles.metricsCardTitle}>{metric.title}</Text>
                      </View>
                      <View style={styles.metricsRow}>
                        <Text style={styles.metricsLabel}>{t('mobileApp.account.total')}</Text>
                        <Text style={styles.metricsValue}>{metric.total}</Text>
                      </View>
                      <View style={styles.metricsRow}>
                        <Text style={styles.metricsLabel}>{t('mobileApp.account.aglit')}</Text>
                        <Text style={styles.metricsValueAglit}>{metric.aglit}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
              <Text style={styles.providerMetricsSubtitle}>
                {t('settingsDialog.emergencyKillSwitchDescription')}
              </Text>
              <TouchableOpacity
                style={[
                  styles.emergencyKillSwitchButton,
                  isEmergencyKillInFlight && styles.deleteAccountButtonDisabled,
                ]}
                onPress={onEmergencyKill}
                disabled={isEmergencyKillInFlight}
              >
                {isEmergencyKillInFlight ? (
                  <ActivityIndicator size="small" color="#fee2e2" />
                ) : (
                  <Text style={styles.emergencyKillSwitchButtonText}>
                    {t('settingsDialog.activateEmergencyKillSwitch')}
                  </Text>
                )}
              </TouchableOpacity>
            </View>

            {showProviderShortcuts ? (
              <View style={styles.providerSettingsSection}>
                <View style={styles.providerSettingsHeader}>
                  <MessageSquare size={16} color="#38bdf8" strokeWidth={2.2} />
                  <Text style={styles.providerSettingsTitle}>
                    {t('mobileApp.account.shortcuts')}
                  </Text>
                </View>
                <Text style={styles.providerSettingsDescription}>
                  Use these URLs in the iPhone Action Button or Shortcuts app to start a chat with
                  an agent.
                </Text>
                {shortcutAgents.length === 0 ? (
                  <Text style={styles.providerErrorText}>{t('mobileApp.account.noAgentsYet')}</Text>
                ) : (
                  shortcutAgents.map((agent: any) => {
                    const voiceUrl = buildQuickLaunchUrl(agent.id, defaultVoiceChatMode);
                    const textUrl = buildQuickLaunchUrl(agent.id, defaultTextChatMode);
                    return (
                      <View key={agent.id} style={styles.shortcutCard}>
                        <Text style={styles.shortcutAgentName} numberOfLines={1}>
                          {agent.name}
                        </Text>
                        <Text style={styles.shortcutAgentId} numberOfLines={1}>
                          {agent.id}
                        </Text>

                        <View style={styles.shortcutLinkBlock}>
                          <View style={styles.shortcutLinkRow}>
                            <View style={styles.shortcutLinkLabel}>
                              <VoiceIconComponent size={14} color="#38bdf8" strokeWidth={2} />
                              <Text style={styles.shortcutLinkLabelText}>
                                {t('settingsDialog.voiceMode')}
                              </Text>
                            </View>
                            <TouchableOpacity
                              style={styles.shortcutOpenButton}
                              onPress={() => onOpenShortcut(voiceUrl)}
                            >
                              <Text style={styles.shortcutOpenButtonText}>
                                {t('common.action.open')}
                              </Text>
                            </TouchableOpacity>
                          </View>
                          <Text selectable style={styles.shortcutUrlText}>
                            {voiceUrl}
                          </Text>
                        </View>

                        <View style={styles.shortcutLinkBlock}>
                          <View style={styles.shortcutLinkRow}>
                            <View style={styles.shortcutLinkLabel}>
                              <MessageSquare size={14} color="#38bdf8" strokeWidth={2} />
                              <Text style={styles.shortcutLinkLabelText}>
                                {t('settingsDialog.textMode')}
                              </Text>
                            </View>
                            <TouchableOpacity
                              style={styles.shortcutOpenButton}
                              onPress={() => onOpenShortcut(textUrl)}
                            >
                              <Text style={styles.shortcutOpenButtonText}>
                                {t('common.action.open')}
                              </Text>
                            </TouchableOpacity>
                          </View>
                          <Text selectable style={styles.shortcutUrlText}>
                            {textUrl}
                          </Text>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            ) : null}

            <View style={styles.providerSettingsSection}>
              <View style={styles.providerSettingsHeader}>
                <Globe size={16} color="#38bdf8" strokeWidth={2.2} />
                <Text style={styles.providerSettingsTitle}>{t('settings.language')}</Text>
              </View>
              <Text style={styles.providerSettingsDescription}>
                {t('settings.languageDescription')}
              </Text>
              <View style={styles.providerFieldContainer}>
                <TouchableOpacity
                  style={styles.providerDropdownButton}
                  onPress={() => setShowLanguageDropdown(!showLanguageDropdown)}
                >
                  <Text style={styles.providerDropdownText}>
                    {languagePreference === SYSTEM_LANGUAGE
                      ? t('settings.languageSystem')
                      : ((LANGUAGE_METADATA as Record<string, { nativeName?: string }>)[
                          languagePreference
                        ]?.nativeName ?? languagePreference)}
                  </Text>
                  <ChevronDown
                    size={16}
                    color="#94a3b8"
                    strokeWidth={2.2}
                    style={{
                      transform: [{ rotate: showLanguageDropdown ? '180deg' : '0deg' }],
                    }}
                  />
                </TouchableOpacity>
                {showLanguageDropdown ? (
                  <View style={styles.providerDropdownMenu}>
                    <TouchableOpacity
                      style={styles.providerDropdownItem}
                      onPress={() => onLanguageChange(SYSTEM_LANGUAGE)}
                    >
                      <View>
                        <Text style={styles.providerDropdownItemText}>
                          {t('settings.languageSystem')}
                        </Text>
                        <Text
                          style={[styles.providerDropdownItemText, { fontSize: 11, opacity: 0.6 }]}
                        >
                          {LANGUAGE_METADATA[getDeviceLanguage()]?.nativeName ||
                            getDeviceLanguage()}
                        </Text>
                      </View>
                      {languagePreference === SYSTEM_LANGUAGE ? (
                        <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                      ) : null}
                    </TouchableOpacity>
                    {Object.entries(LANGUAGE_METADATA).map(([code, meta]) => (
                      <TouchableOpacity
                        key={code}
                        style={styles.providerDropdownItem}
                        onPress={() => onLanguageChange(code)}
                      >
                        <View>
                          <Text style={styles.providerDropdownItemText}>{meta.nativeName}</Text>
                          <Text
                            style={[
                              styles.providerDropdownItemText,
                              { fontSize: 11, opacity: 0.6 },
                            ]}
                          >
                            {meta.englishName}
                          </Text>
                        </View>
                        {languagePreference === code ? (
                          <Check size={16} color="#38bdf8" strokeWidth={2.2} />
                        ) : null}
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>

            <View style={styles.dataSection}>
              <View style={styles.dataSectionHeader}>
                <AlertTriangle size={16} color="#38bdf8" strokeWidth={2.2} />
                <Text style={styles.dataSectionTitle}>{t('webApp.data')}</Text>
              </View>
              <Text style={styles.providerMetricsSubtitle}>
                {t('settingsDialog.clearSessionDataDescription')}
              </Text>
              <TouchableOpacity
                style={[
                  styles.clearSessionDataButton,
                  isClearingSessionData && styles.deleteAccountButtonDisabled,
                ]}
                onPress={onClearSessionData}
                disabled={isClearingSessionData}
              >
                {isClearingSessionData ? (
                  <ActivityIndicator size="small" color="#fee2e2" />
                ) : (
                  <Text style={styles.clearSessionDataButtonText}>
                    {t('settingsDialog.clearAllSessions')}
                  </Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.deleteAccountButton,
                  isDeletingAccount && styles.deleteAccountButtonDisabled,
                ]}
                onPress={onDeleteAccount}
                disabled={isDeletingAccount}
              >
                {isDeletingAccount ? (
                  <ActivityIndicator size="small" color="#fee2e2" />
                ) : (
                  <Text style={styles.deleteAccountButtonText}>{t('settings.deleteAccount')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>

        <View style={styles.accountDrawerFooter}>
          <TouchableOpacity style={styles.signOutButton} onPress={onSignOut}>
            <LogOut size={18} color="#38bdf8" strokeWidth={2.2} />
            <Text style={styles.signOutButtonLabel}>{t('common.auth.signOut')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </MobileSlideOver>
  );
}
