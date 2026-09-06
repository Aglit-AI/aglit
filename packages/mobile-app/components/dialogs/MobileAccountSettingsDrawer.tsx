import { useMemo } from 'react';

import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';
import { Cpu, HardDrive, Network, Server } from 'lucide-react-native';

import { useTypedTranslation } from '../../i18n';
import { formatMetricBytes, formatMetricPercent } from '../../lib/mobileAppHelpers';
import {
  DEFAULT_TEXT_CHAT_MODE,
  DEFAULT_VOICE_CHAT_MODE,
  buildQuickLaunchUrl,
} from '../../links/mobileDeepLinks';
import { useMobileAccountSettingsDrawerStore } from '../../stores/mobile-account-settings-drawer-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileAccountDrawerPanel } from '../account/MobileAccountDrawerPanel';
import { SocialBrandIconMobile } from '../icons/SocialBrandIconMobile';
import { VoiceBarsIcon } from '../icons/VoiceBarsIcon';

const PROVIDER_OPTIONS: Provider[] = [
  'aglit',
  'codex',
  'claude',
  'gemini',
  'grok',
  'copilot',
  'qwen',
  'ollama',
];
const SHOW_VISION_PROVIDER_SETTINGS = process.env.EXPO_PUBLIC_SHOW_VISION_PROVIDER_SETTINGS === '1';
const SHOW_PROVIDER_SHORTCUTS = process.env.EXPO_PUBLIC_SHOW_PROVIDER_SHORTCUTS === '1';
const PROVIDER_ICONS: Record<Provider, ReturnType<typeof require>> = {
  aglit: require('../../assets/icon.png'),
  claude: require('../../assets/anthropic.png'),
  codex: require('../../assets/chat-gpt.png'),
  gemini: require('../../assets/google.png'),
  grok: require('../../assets/grok.png'),
  qwen: require('../../assets/qwen.png'),
  copilot: require('../../assets/copilot.png'),
  mock: require('../../assets/icon.png'),
  custom: require('../../assets/icon.png'),
  ollama: require('../../assets/ollama.png'),
};

export function MobileAccountSettingsDrawer() {
  const { t } = useTypedTranslation();
  const drawerState = useMobileAccountSettingsDrawerStore(store => store.drawerState);
  const safeDrawerState = {
    ...drawerState,
    chatModels: Array.isArray(drawerState.chatModels) ? drawerState.chatModels : [],
    visionModels: Array.isArray(drawerState.visionModels) ? drawerState.visionModels : [],
    shortcutAgents: Array.isArray(drawerState.shortcutAgents) ? drawerState.shortcutAgents : [],
    aglitRouteTargets: Array.isArray(drawerState.aglitRouteTargets)
      ? drawerState.aglitRouteTargets
      : [],
    closeAccountDrawer:
      typeof drawerState.closeAccountDrawer === 'function'
        ? drawerState.closeAccountDrawer
        : () => {},
    handleProviderSelect:
      typeof drawerState.handleProviderSelect === 'function'
        ? drawerState.handleProviderSelect
        : () => {},
    handleModelSelect:
      typeof drawerState.handleModelSelect === 'function'
        ? drawerState.handleModelSelect
        : () => {},
    handleVisionProviderSelect:
      typeof drawerState.handleVisionProviderSelect === 'function'
        ? drawerState.handleVisionProviderSelect
        : () => {},
    handleVisionModelSelect:
      typeof drawerState.handleVisionModelSelect === 'function'
        ? drawerState.handleVisionModelSelect
        : () => {},
    handleAglitRouteTargetToggle:
      typeof drawerState.handleAglitRouteTargetToggle === 'function'
        ? drawerState.handleAglitRouteTargetToggle
        : () => {},
    confirmEmergencyKillSwitch:
      typeof drawerState.confirmEmergencyKillSwitch === 'function'
        ? drawerState.confirmEmergencyKillSwitch
        : () => {},
    openShortcutUrl:
      typeof drawerState.openShortcutUrl === 'function' ? drawerState.openShortcutUrl : () => {},
    handleLanguageChange:
      typeof drawerState.handleLanguageChange === 'function'
        ? drawerState.handleLanguageChange
        : () => {},
    isAglitEmployee: drawerState.isAglitEmployee === true,
    spoofEmail: typeof drawerState.spoofEmail === 'string' ? drawerState.spoofEmail : null,
    spoofEmailInput:
      typeof drawerState.spoofEmailInput === 'string' ? drawerState.spoofEmailInput : '',
    setSpoofEmailInput:
      typeof drawerState.setSpoofEmailInput === 'function'
        ? drawerState.setSpoofEmailInput
        : () => {},
    applySpoofing:
      typeof drawerState.applySpoofing === 'function' ? drawerState.applySpoofing : () => {},
    stopSpoofing:
      typeof drawerState.stopSpoofing === 'function' ? drawerState.stopSpoofing : () => {},
    confirmClearSessionData:
      typeof drawerState.confirmClearSessionData === 'function'
        ? drawerState.confirmClearSessionData
        : () => {},
    confirmDeleteAccount:
      typeof drawerState.confirmDeleteAccount === 'function'
        ? drawerState.confirmDeleteAccount
        : () => {},
    handleAccountSignOut:
      typeof drawerState.handleAccountSignOut === 'function'
        ? drawerState.handleAccountSignOut
        : () => {},
    setShowProviderDropdown:
      typeof drawerState.setShowProviderDropdown === 'function'
        ? drawerState.setShowProviderDropdown
        : () => {},
    setShowModelDropdown:
      typeof drawerState.setShowModelDropdown === 'function'
        ? drawerState.setShowModelDropdown
        : () => {},
    setShowVisionProviderDropdown:
      typeof drawerState.setShowVisionProviderDropdown === 'function'
        ? drawerState.setShowVisionProviderDropdown
        : () => {},
    setShowVisionModelDropdown:
      typeof drawerState.setShowVisionModelDropdown === 'function'
        ? drawerState.setShowVisionModelDropdown
        : () => {},
    setShowLanguageDropdown:
      typeof drawerState.setShowLanguageDropdown === 'function'
        ? drawerState.setShowLanguageDropdown
        : () => {},
    handleSocialLinkPress:
      typeof drawerState.handleSocialLinkPress === 'function'
        ? drawerState.handleSocialLinkPress
        : () => {},
  };
  const computerMetrics = drawerState.computerMetrics as
    | {
        system?: {
          cpuPercent?: number;
          memoryUsedBytes?: number;
          memoryTotalBytes?: number;
          diskUsedBytes?: number;
          diskTotalBytes?: number;
        };
        aglit?: {
          cpuPercent?: number;
          memoryUsedBytes?: number;
          diskUsedBytes?: number;
          socketsOpen?: number;
          socketsMax?: number;
          proxySocketsOpen?: number;
          proxySocketsMax?: number;
        };
      }
    | null
    | undefined;
  const computerMetricCards = useMemo(
    () => [
      {
        key: 'cpu',
        title: 'CPU',
        icon: Cpu,
        total: formatMetricPercent(computerMetrics?.system?.cpuPercent),
        aglit: formatMetricPercent(computerMetrics?.aglit?.cpuPercent),
      },
      {
        key: 'memory',
        title: 'Memory',
        icon: Server,
        total:
          typeof computerMetrics?.system?.memoryUsedBytes === 'number' &&
          typeof computerMetrics?.system?.memoryTotalBytes === 'number'
            ? `${formatMetricBytes(computerMetrics.system.memoryUsedBytes)} / ${formatMetricBytes(
                computerMetrics.system.memoryTotalBytes
              )}`
            : '--',
        aglit: formatMetricBytes(computerMetrics?.aglit?.memoryUsedBytes),
      },
      {
        key: 'disk',
        title: 'Disk',
        icon: HardDrive,
        total:
          typeof computerMetrics?.system?.diskUsedBytes === 'number' &&
          typeof computerMetrics?.system?.diskTotalBytes === 'number'
            ? `${formatMetricBytes(computerMetrics.system.diskUsedBytes)} / ${formatMetricBytes(
                computerMetrics.system.diskTotalBytes
              )}`
            : '--',
        aglit: formatMetricBytes(computerMetrics?.aglit?.diskUsedBytes),
      },
      {
        key: 'sockets',
        title: 'Sockets',
        icon: Network,
        total:
          typeof computerMetrics?.aglit?.socketsOpen === 'number' &&
          typeof computerMetrics?.aglit?.socketsMax === 'number'
            ? `${computerMetrics.aglit.socketsOpen} / ${computerMetrics.aglit.socketsMax}`
            : '--',
        aglit:
          typeof computerMetrics?.aglit?.proxySocketsOpen === 'number' &&
          typeof computerMetrics?.aglit?.proxySocketsMax === 'number'
            ? `${computerMetrics.aglit.proxySocketsOpen} / ${computerMetrics.aglit.proxySocketsMax}`
            : '--',
      },
    ],
    [computerMetrics]
  );

  return (
    <MobileAccountDrawerPanel
      {...safeDrawerState}
      computerMetricCards={computerMetricCards}
      styles={styles}
      t={t}
      SocialBrandIconMobile={SocialBrandIconMobile}
      providerIcons={PROVIDER_ICONS}
      providerOptions={PROVIDER_OPTIONS}
      providerDisplayLabel={providerDisplayLabel}
      showVisionProviderSettings={SHOW_VISION_PROVIDER_SETTINGS}
      showProviderShortcuts={SHOW_PROVIDER_SHORTCUTS}
      buildQuickLaunchUrl={buildQuickLaunchUrl}
      DEFAULT_VOICE_CHAT_MODE={DEFAULT_VOICE_CHAT_MODE}
      DEFAULT_TEXT_CHAT_MODE={DEFAULT_TEXT_CHAT_MODE}
      VoiceBarsIcon={VoiceBarsIcon}
    />
  );
}
