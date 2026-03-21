import { useMobileInfoWebDialogStore } from '../../stores/mobile-info-web-dialog-store';

export function useMobileInfoWebDialog() {
  return useMobileInfoWebDialogStore(state => state.dialogState);
}
