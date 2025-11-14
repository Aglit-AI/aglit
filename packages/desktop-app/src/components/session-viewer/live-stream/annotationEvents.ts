export const OPEN_TOOL_DIALOG_EVENT = 'session-viewer:open-tool-dialog';

export interface OpenToolDialogEventDetail {
  annotationId?: string;
  toolId?: string;
  sessionId?: string;
}

export const dispatchOpenToolDialogEvent = (detail: OpenToolDialogEventDetail): void => {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<OpenToolDialogEventDetail>(OPEN_TOOL_DIALOG_EVENT, {
      detail,
    })
  );
};
