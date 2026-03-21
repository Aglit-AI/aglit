import { useEffect, type MutableRefObject } from 'react';
import type { TextInput } from 'react-native';

import type { TypedTFunction } from '../../i18n';
import { useAnywhereAccessDialogStoreState } from '../../stores/anywhere-access-dialog-store';
import type { mobileAppStyles } from '../../styles/mobileAppStyles';

export type AnywhereAccessDialogViewState = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  visible: boolean;
  agentsError: string | null;
  chatsError: string | null;
  requestChallenge: () => Promise<void>;
  verifyCode: () => Promise<void>;
  onClose: () => void;
  onRetry: () => void;
  onReconnect: () => void;
  pinInputRefs: MutableRefObject<Array<TextInput | null>>;
  desktopUnreachableError: string;
  connectionLostError: string;
};

export function useAnywhereAccessDialogStore(props: AnywhereAccessDialogViewState): void {
  const setDialogState = useAnywhereAccessDialogStoreState(state => state.setDialogState);

  useEffect(() => {
    setDialogState(props);
  }, [props, setDialogState]);
}
