import { useEffect, type ComponentType, type RefObject } from 'react';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';

import type { TypedTFunction } from '../../i18n';
import type { MobileHomeWidgetItem } from '../../components/home/MobileHomeWidgetsSection';
import type { AgentSummary, TaskSummary } from '../../types/mobileApp';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import { useMobileDashboardPageStore } from '../../stores/mobile-dashboard-page-store';

export type UseHomePageStoreProps = {
  layout: {
    styles: typeof mobileAppStyles;
    sectionMaxWidth: number;
    widgetCardWidth: number;
    taskCardWidth: number | `${number}%`;
    agentPageWidth: number;
    agentCardWidth: number | `${number}%`;
    buildCardSize: number;
    agentsPagerRef: RefObject<ScrollViewType | null>;
  };
  desktopStatus: {
    t: TypedTFunction;
    agentsError: string | null;
    chatsError: string | null;
    agentsLoading: boolean;
    openTwoFactorDialogForDevice: (
      deviceId: string | null,
      options?: { allowAnyDevice?: boolean }
    ) => void;
    connectionLost: string;
    deviceSetupRequired: string;
    desktopUnreachable: string;
  };
  resources: {
    scopedHomeWidgets: MobileHomeWidgetItem[];
    homeWidgetsLoading: boolean;
    homeTasks: TaskSummary[];
    displayedAgents: AgentSummary[];
    agentPages: AgentSummary[][];
    agentsSectionTitle: string;
    homeBuildShortcuts: HomeBuildShortcutItem[];
  };
  actions: {
    handleOpenHomeWidgetLink: (url: string) => void;
    handleAgentsPagerMomentumEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    openAgentChat: (agent: AgentSummary, mode?: 'chat' | 'speak' | 'voice') => void;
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

export type HomePageViewState = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  scopedHomeWidgets: MobileHomeWidgetItem[];
  homeWidgetsLoading: boolean;
  widgetCardWidth: number;
  handleOpenHomeWidgetLink: (url: string) => void;
  homeTasks: TaskSummary[];
  taskCardWidth: number | `${number}%`;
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
  VoiceIconComponent: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
  homeBuildShortcuts: HomeBuildShortcutItem[];
  buildCardSize: number;
  hasPersistentComputerFooter: boolean;
  currentComputerName: string | null;
  canSwitchComputers: boolean;
  openWorkspaceComputerPicker: (tab: 'workspaces' | 'computers') => void;
  CONNECTION_LOST: string;
  DEVICE_SETUP_REQUIRED: string;
  DESKTOP_UNREACHABLE: string;
  chatsError: string | null;
};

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

export function useHomePageStore(props: UseHomePageStoreProps): void {
  const { layout, desktopStatus, resources, actions, computerFooter, voiceBarsIcon } = props;
  const setPageState = useMobileDashboardPageStore(state => state.setPageState);

  useEffect(() => {
    const nextState: HomePageViewState = {
      styles: layout.styles,
      t: desktopStatus.t,
      sectionMaxWidth: layout.sectionMaxWidth,
      scopedHomeWidgets: resources.scopedHomeWidgets,
      homeWidgetsLoading: resources.homeWidgetsLoading,
      widgetCardWidth: layout.widgetCardWidth,
      handleOpenHomeWidgetLink: actions.handleOpenHomeWidgetLink,
      homeTasks: resources.homeTasks,
      taskCardWidth: layout.taskCardWidth,
      agentsSectionTitle: resources.agentsSectionTitle,
      agentsLoading: desktopStatus.agentsLoading,
      agentsError: desktopStatus.agentsError,
      displayedAgents: resources.displayedAgents,
      agentPages: resources.agentPages,
      agentsPagerRef: layout.agentsPagerRef,
      agentPageWidth: layout.agentPageWidth,
      agentCardWidth: layout.agentCardWidth,
      handleAgentsPagerMomentumEnd: actions.handleAgentsPagerMomentumEnd,
      openTwoFactorDialogForDevice: desktopStatus.openTwoFactorDialogForDevice,
      openAgentChat: actions.openAgentChat,
      VoiceIconComponent: voiceBarsIcon,
      homeBuildShortcuts: resources.homeBuildShortcuts,
      buildCardSize: layout.buildCardSize,
      hasPersistentComputerFooter: computerFooter.hasPersistentComputerFooter,
      currentComputerName: computerFooter.currentComputerName,
      canSwitchComputers: computerFooter.canSwitchComputers,
      openWorkspaceComputerPicker: computerFooter.openWorkspaceComputerPicker,
      CONNECTION_LOST: desktopStatus.connectionLost,
      DEVICE_SETUP_REQUIRED: desktopStatus.deviceSetupRequired,
      DESKTOP_UNREACHABLE: desktopStatus.desktopUnreachable,
      chatsError: desktopStatus.chatsError,
    };
    setPageState(nextState);
  }, [
    actions.handleAgentsPagerMomentumEnd,
    actions.handleOpenHomeWidgetLink,
    actions.openAgentChat,
    computerFooter.canSwitchComputers,
    computerFooter.currentComputerName,
    computerFooter.hasPersistentComputerFooter,
    computerFooter.openWorkspaceComputerPicker,
    desktopStatus.agentsError,
    desktopStatus.agentsLoading,
    desktopStatus.chatsError,
    desktopStatus.connectionLost,
    desktopStatus.desktopUnreachable,
    desktopStatus.deviceSetupRequired,
    desktopStatus.openTwoFactorDialogForDevice,
    desktopStatus.t,
    layout.agentCardWidth,
    layout.agentPageWidth,
    layout.agentsPagerRef,
    layout.buildCardSize,
    layout.sectionMaxWidth,
    layout.styles,
    layout.taskCardWidth,
    layout.widgetCardWidth,
    resources.agentPages,
    resources.agentsSectionTitle,
    resources.displayedAgents,
    resources.homeBuildShortcuts,
    resources.homeTasks,
    resources.homeWidgetsLoading,
    resources.scopedHomeWidgets,
    setPageState,
    voiceBarsIcon,
  ]);
}
