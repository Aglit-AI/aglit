import { useEffect } from 'react';

import type { TypedTFunction } from '../../i18n';
import { useStopAllConfirmDialogStoreState } from '../../stores/stop-all-confirm-dialog-store';
import { useStopAllDialogStateStore } from '../../stores/stop-all-dialog-state-store';
import type { mobileAppStyles } from '../../styles/mobileAppStyles';

export type StopAllConfirmDialogViewState = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  visible: boolean;
  busy: boolean;
  setVisible: (value: boolean) => void;
  confirm: () => Promise<void>;
};

export type UseStopAllConfirmDialogStoreProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  confirm: () => Promise<void>;
};

export function useStopAllConfirmDialogStore(props: UseStopAllConfirmDialogStoreProps): void {
  const setDialogState = useStopAllConfirmDialogStoreState(state => state.setDialogState);
  const visible = useStopAllDialogStateStore(state => state.showStopAllConfirm);
  const busy = useStopAllDialogStateStore(state => state.isStoppingAll);
  const setVisible = useStopAllDialogStateStore(state => state.setShowStopAllConfirm);

  useEffect(() => {
    const nextState: StopAllConfirmDialogViewState = {
      ...props,
      visible,
      busy,
      setVisible,
    };
    setDialogState(nextState);
  }, [busy, props, setDialogState, setVisible, visible]);
}
