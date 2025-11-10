import { createContext, useContext } from 'react';

interface DialogPortalContextValue {
  portalContainer: HTMLElement | null;
}

export const DialogPortalContext = createContext<DialogPortalContextValue>({
  portalContainer: null,
});

export const useDialogPortal = () => useContext(DialogPortalContext);
