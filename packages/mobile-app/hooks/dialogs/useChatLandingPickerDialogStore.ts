import { useEffect } from 'react';
import type { ImageSourcePropType } from 'react-native';

import type { RemoteDevicePickerEntry } from '../../components/remote-access/RemoteDevicePickerModal';
import { useChatLandingPickerDialogStoreState } from '../../stores/chat-landing-picker-dialog-store';
import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import type { mobileAppStyles } from '../../styles/mobileAppStyles';

export type ChatLandingPickerTab = 'workspaces' | 'computers';

export type ChatLandingPickerSection = {
  key: string;
  label: string;
  options: Array<{
    id: string;
    title: string;
    subtitle: string;
    kind?: 'default' | 'reference';
    logoSource?: ImageSourcePropType | null;
  }>;
};

export type ChatLandingPickerDialogViewState = {
  styles: typeof mobileAppStyles;
  visible: boolean;
  refreshing: boolean;
  sections: ChatLandingPickerSection[];
  selectedId: string;
  tab: ChatLandingPickerTab;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  activeDeviceId: string | null;
  linkedDeviceIds: Record<string, boolean>;
  currentComputerName: string | null;
  setVisible: (value: boolean) => void;
  setTab: (value: ChatLandingPickerTab) => void;
  refresh: () => Promise<void>;
  selectWorkspace: (id: string) => void;
  selectDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
};

export type UseChatLandingPickerDialogStoreProps = {
  styles: typeof mobileAppStyles;
  sections: ChatLandingPickerSection[];
  selectedId: string;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  activeDeviceId: string | null;
  linkedDeviceIds: Record<string, boolean>;
  currentComputerName: string | null;
  refresh: () => Promise<void>;
  selectWorkspace: (id: string) => void;
  selectDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
};

export function useChatLandingPickerDialogStore(props: UseChatLandingPickerDialogStoreProps): void {
  const setDialogState = useChatLandingPickerDialogStoreState(state => state.setDialogState);
  const visible = useChatLandingPickerStateStore(state => state.showChatLandingAglitPicker);
  const refreshing = useChatLandingPickerStateStore(state => state.chatLandingAglitRefreshing);
  const tab = useChatLandingPickerStateStore(state => state.chatLandingPickerTab);
  const setVisible = useChatLandingPickerStateStore(state => state.setShowChatLandingAglitPicker);
  const setTab = useChatLandingPickerStateStore(state => state.setChatLandingPickerTab);

  useEffect(() => {
    const nextState: ChatLandingPickerDialogViewState = {
      ...props,
      visible,
      refreshing,
      tab,
      setVisible,
      setTab: (value: ChatLandingPickerTab) => setTab(value),
    };
    setDialogState(nextState);
  }, [props, refreshing, setDialogState, setTab, setVisible, tab, visible]);
}
