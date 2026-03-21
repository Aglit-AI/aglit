import { useEffect, type ReactElement } from 'react';

import type { TypedTFunction } from '../../i18n';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import { useMobileInfoWebDialogStore } from '../../stores/mobile-info-web-dialog-store';

export type UseInfoWebDialogStoreProps = {
  infoModal: { title: string; url: string } | null;
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  renderChatLoadingScreen: () => ReactElement;
  setInfoModal: (value: { title: string; url: string } | null) => void;
};

export type InfoWebDialogViewState = {
  infoModal: { title: string; url: string } | null;
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  renderChatLoadingScreen: () => ReactElement;
  onCloseInfoModal: () => void;
};

export function useInfoWebDialogStore(props: UseInfoWebDialogStoreProps): void {
  const setDialogState = useMobileInfoWebDialogStore(state => state.setDialogState);

  useEffect(() => {
    const nextState: InfoWebDialogViewState = {
      infoModal: props.infoModal,
      styles: props.styles,
      t: props.t,
      renderChatLoadingScreen: props.renderChatLoadingScreen,
      onCloseInfoModal: () => props.setInfoModal(null),
    };
    setDialogState(nextState);
  }, [props, setDialogState]);
}
