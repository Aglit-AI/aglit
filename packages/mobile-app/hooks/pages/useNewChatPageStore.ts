import { useEffect, type ComponentType, type MutableRefObject } from 'react';
import type { TypedTFunction } from '../../i18n';
import type {
  MobileChatLandingMusicPreview,
  MobileChatLandingSuggestionItem,
} from '../../components/home/chatLandingSuggestions';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import { useMobileChatPageStore } from '../../stores/mobile-chat-page-store';

export type UseNewChatPageStoreProps = {
  layout: {
    styles: typeof mobileAppStyles;
    sectionMaxWidth: number;
    windowHeight: number;
    themeStyles: {
      title: Record<string, unknown>;
      subtitle: Record<string, unknown>;
      composer: Record<string, unknown>;
      gradientColors: [string, string, string];
    };
  };
  copy: {
    titleLabel: string;
    description: string;
    selectedAgentName: string;
    composerPlaceholder: string;
  };
  workspaceAgent: {
    canCycle: boolean;
    cycle: (direction: -1 | 1) => void;
  };
  composer: {
    draft: string;
    setDraft: (value: string) => void;
    submitting: boolean;
    openAgent: (mode?: 'text' | 'voice') => void;
    submit: (message?: string, options?: { provider?: 'codex' | 'claude' | 'gemini' }) => Promise<void>;
  };
  suggestions: {
    items: MobileChatLandingSuggestionItem[];
    primaryMusicPreview: MobileChatLandingMusicPreview | null;
    musicPreviews: MobileChatLandingMusicPreview[];
    previewImageHeaders: Record<string, string>;
    ignoreSuggestionPressUntilRef: MutableRefObject<number>;
    setMainScrollEnabled: (value: boolean) => void;
    appendBatch: () => void;
    useWorkspaceTaskRailOnly: boolean;
    refreshing: boolean;
    hasPersonalizationRun: boolean;
    personalizeDialogOpen: boolean;
    setPersonalizeDialogOpen: (value: boolean) => void;
    shuffle: () => void;
    personalize: () => Promise<void>;
  };
  desktopStatus: {
    t: TypedTFunction;
    agentsError: string | null;
    chatsError: string | null;
    openTwoFactorDialogForDevice: (
      deviceId: string | null,
      options?: { allowAnyDevice?: boolean }
    ) => void;
    connectionLost: string;
    deviceSetupRequired: string;
    desktopUnreachable: string;
  };
  computerFooter: {
    hasPersistentComputerFooter: boolean;
    currentComputerName: string | null;
    canSwitchComputers: boolean;
    openWorkspaceComputerPicker: (tab: 'workspaces' | 'computers') => void;
  };
  voiceBarsIcon: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
};

export type NewChatPageViewState = {
  styles: typeof mobileAppStyles;
  sectionMaxWidth: number;
  windowHeight: number;
  chatLandingTitleLabel: string;
  chatLandingDescription: string;
  canCycleWorkspaceAgents: boolean;
  cycleWorkspaceAgent: (direction: -1 | 1) => void;
  chatLandingThemeStyles: {
    title: Record<string, unknown>;
    subtitle: Record<string, unknown>;
    composer: Record<string, unknown>;
    gradientColors: [string, string, string];
  };
  chatLandingDraft: string;
  setChatLandingDraft: (value: string) => void;
  selectedChatLandingAgentName: string;
  chatLandingComposerPlaceholder: string;
  chatLandingSubmitting: boolean;
  openChatLandingAgent: (mode?: 'text' | 'voice') => void;
  handleSubmitChatLanding: (
    message?: string,
    options?: { provider?: 'codex' | 'claude' | 'gemini' }
  ) => Promise<void>;
  VoiceIconComponent: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
  chatLandingDisplayedSuggestionItems: MobileChatLandingSuggestionItem[];
  chatLandingPrimaryMusicPreview: MobileChatLandingMusicPreview | null;
  chatLandingMusicPreviews: MobileChatLandingMusicPreview[];
  chatLandingPreviewImageHeaders: Record<string, string>;
  ignoreSuggestionPressUntilRef: MutableRefObject<number>;
  setMainScrollEnabled: (value: boolean) => void;
  appendChatLandingSuggestionBatch: () => void;
  chatLandingUseWorkspaceTaskRailOnly: boolean;
  chatLandingRefreshingSuggestions: boolean;
  hasActiveChatLandingPersonalizationRun: boolean;
  chatLandingPersonalizeDialogOpen: boolean;
  setChatLandingPersonalizeDialogOpen: (value: boolean) => void;
  handleShuffleChatLandingSuggestions: () => void;
  handlePersonalizeChatLandingSuggestions: () => Promise<void>;
  t: TypedTFunction;
  agentsError: string | null;
  chatsError: string | null;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
  CONNECTION_LOST: string;
  DEVICE_SETUP_REQUIRED: string;
  DESKTOP_UNREACHABLE: string;
  hasPersistentComputerFooter: boolean;
  currentComputerName: string | null;
  canSwitchComputers: boolean;
  openWorkspaceComputerPicker: (tab: 'workspaces' | 'computers') => void;
};

export function useNewChatPageStore(props: UseNewChatPageStoreProps): void {
  const {
    layout,
    copy,
    workspaceAgent,
    composer,
    suggestions,
    desktopStatus,
    computerFooter,
    voiceBarsIcon,
  } = props;
  const setPageState = useMobileChatPageStore(state => state.setPageState);

  useEffect(() => {
    const nextState: NewChatPageViewState = {
      styles: layout.styles,
      sectionMaxWidth: layout.sectionMaxWidth,
      windowHeight: layout.windowHeight,
      chatLandingTitleLabel: copy.titleLabel,
      chatLandingDescription: copy.description,
      canCycleWorkspaceAgents: workspaceAgent.canCycle,
      cycleWorkspaceAgent: workspaceAgent.cycle,
      chatLandingThemeStyles: layout.themeStyles,
      chatLandingDraft: composer.draft,
      setChatLandingDraft: composer.setDraft,
      selectedChatLandingAgentName: copy.selectedAgentName,
      chatLandingComposerPlaceholder: copy.composerPlaceholder,
      chatLandingSubmitting: composer.submitting,
      openChatLandingAgent: composer.openAgent,
      handleSubmitChatLanding: composer.submit,
      VoiceIconComponent: voiceBarsIcon,
      chatLandingDisplayedSuggestionItems: suggestions.items,
      chatLandingPrimaryMusicPreview: suggestions.primaryMusicPreview,
      chatLandingMusicPreviews: suggestions.musicPreviews,
      chatLandingPreviewImageHeaders: suggestions.previewImageHeaders,
      ignoreSuggestionPressUntilRef: suggestions.ignoreSuggestionPressUntilRef,
      setMainScrollEnabled: suggestions.setMainScrollEnabled,
      appendChatLandingSuggestionBatch: suggestions.appendBatch,
      chatLandingUseWorkspaceTaskRailOnly: suggestions.useWorkspaceTaskRailOnly,
      chatLandingRefreshingSuggestions: suggestions.refreshing,
      hasActiveChatLandingPersonalizationRun: suggestions.hasPersonalizationRun,
      chatLandingPersonalizeDialogOpen: suggestions.personalizeDialogOpen,
      setChatLandingPersonalizeDialogOpen: suggestions.setPersonalizeDialogOpen,
      handleShuffleChatLandingSuggestions: suggestions.shuffle,
      handlePersonalizeChatLandingSuggestions: suggestions.personalize,
      t: desktopStatus.t,
      agentsError: desktopStatus.agentsError,
      chatsError: desktopStatus.chatsError,
      openTwoFactorDialogForDevice: desktopStatus.openTwoFactorDialogForDevice,
      CONNECTION_LOST: desktopStatus.connectionLost,
      DEVICE_SETUP_REQUIRED: desktopStatus.deviceSetupRequired,
      DESKTOP_UNREACHABLE: desktopStatus.desktopUnreachable,
      hasPersistentComputerFooter: computerFooter.hasPersistentComputerFooter,
      currentComputerName: computerFooter.currentComputerName,
      canSwitchComputers: computerFooter.canSwitchComputers,
      openWorkspaceComputerPicker: computerFooter.openWorkspaceComputerPicker,
    };
    setPageState(nextState);
  }, [
    composer.draft,
    composer.openAgent,
    composer.setDraft,
    composer.submit,
    composer.submitting,
    computerFooter.canSwitchComputers,
    computerFooter.currentComputerName,
    computerFooter.hasPersistentComputerFooter,
    computerFooter.openWorkspaceComputerPicker,
    copy.description,
    copy.composerPlaceholder,
    copy.selectedAgentName,
    copy.titleLabel,
    desktopStatus.agentsError,
    desktopStatus.chatsError,
    desktopStatus.connectionLost,
    desktopStatus.desktopUnreachable,
    desktopStatus.deviceSetupRequired,
    desktopStatus.openTwoFactorDialogForDevice,
    desktopStatus.t,
    layout.sectionMaxWidth,
    layout.styles,
    layout.themeStyles,
    layout.windowHeight,
    setPageState,
    suggestions.appendBatch,
    suggestions.hasPersonalizationRun,
    suggestions.ignoreSuggestionPressUntilRef,
    suggestions.items,
    suggestions.musicPreviews,
    suggestions.personalize,
    suggestions.personalizeDialogOpen,
    suggestions.previewImageHeaders,
    suggestions.primaryMusicPreview,
    suggestions.refreshing,
    suggestions.setMainScrollEnabled,
    suggestions.setPersonalizeDialogOpen,
    suggestions.shuffle,
    suggestions.useWorkspaceTaskRailOnly,
    voiceBarsIcon,
    workspaceAgent.canCycle,
    workspaceAgent.cycle,
  ]);
}
