import { create } from 'zustand';
import type { MutableRefObject } from 'react';
import type {
  MobileChatLandingMusicPreview,
  MobileChatLandingSuggestionItem,
} from '../components/home/chatLandingSuggestions';
import type { MobileChatLaunchIntent } from '../types/mobileApp';
import { areShallowEqual } from './page-state-store-utils';

export type NewChatPageViewState = {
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
  chatLandingEmailTriggerMailboxes: string[];
  showDemoDeviceHint: boolean;
  chatLandingComposerPlaceholder: string;
  chatLandingSubmitting: boolean;
  hasActiveChatLandingAgentSession: boolean;
  onStopActiveChatLandingAgentSession: () => void;
  openChatLandingAgent: (
    mode?: 'text' | 'voice',
    options?: { launchIntent?: MobileChatLaunchIntent | null }
  ) => void;
  handleSubmitChatLanding: (
    message?: string,
    options?: { provider?: 'codex' | 'claude' | 'gemini' }
  ) => Promise<void>;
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
  agentsError: string | null;
  chatsError: string | null;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
};

type MobileChatPageStoreState = {
  pageState: NewChatPageViewState | null;
  setPageState: (value: NewChatPageViewState) => void;
};

export const useMobileChatPageStore = create<MobileChatPageStoreState>(set => ({
  pageState: null,
  setPageState: value =>
    set(state =>
      areShallowEqual(
        state.pageState as Record<string, unknown> | null,
        value as Record<string, unknown>
      )
        ? state
        : { pageState: value }
    ),
}));
