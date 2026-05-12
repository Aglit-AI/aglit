import { create } from 'zustand';
import type { ComponentType, RefObject } from 'react';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';
import { areShallowEqual } from './page-state-store-utils';

import type { MobileHomeWidgetItem } from '../components/home/MobileHomeWidgetsSection';
import type { AgentSummary, TaskSummary } from '../types/mobileApp';

export type HomeBuildShortcutItem = {
  key: string;
  title: string;
  description: string;
  icon: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
  onPress: () => void;
};

export type HomePageViewState = {
  sectionMaxWidth: number;
  scopedHomeWidgets: MobileHomeWidgetItem[];
  homeWidgetsLoading: boolean;
  widgetCardWidth: number;
  handleOpenHomeWidgetLink: (url: string) => void;
  homeTasks: TaskSummary[];
  taskCardWidth: number | `${number}%`;
  resolveRenderableAssetUrl: (value?: string | null) => string | undefined;
  chatLandingPreviewImageHeaders?: Record<string, string>;
  workspaceLogoUrl?: string | null;
  agentsSectionTitle: string;
  agentsLoading: boolean;
  agentsError: string | null;
  displayedAgents: AgentSummary[];
  agentPages: AgentSummary[][];
  agentsPagerRef: RefObject<ScrollViewType | null>;
  agentPageWidth: number;
  agentCardWidth: number | `${number}%`;
  handleAgentsPagerMomentumEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
  openAgentChat: (agent: AgentSummary, mode?: 'chat' | 'speak' | 'voice') => void;
  homeBuildShortcuts: HomeBuildShortcutItem[];
  buildCardSize: number;
  chatsError: string | null;
};

type MobileDashboardPageStoreState = {
  pageState: HomePageViewState | null;
  setPageState: (value: HomePageViewState) => void;
};

export const useMobileDashboardPageStore = create<MobileDashboardPageStoreState>(set => ({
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
