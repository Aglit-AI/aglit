import { useEffect, useRef } from 'react';

/**
 * Stack of open dialogs, ordered by z-index (highest last).
 * Each entry contains the dialog's unique id and its close callback.
 */
interface DialogEntry {
  id: string;
  zIndex: number;
  onClose: () => void;
}

const dialogStack: DialogEntry[] = [];
let nextDialogId = 0;

/** Shared web/native Back handling: dismiss the top overlay before navigation. */
export function closeTopDialog(): boolean {
  if (!dialogStack.length) return false;
  const top = dialogStack.reduce((previous, current) =>
    current.zIndex >= previous.zIndex ? current : previous
  );
  top.onClose();
  return true;
}

function nativeBackHandler(event: Event) {
  if (closeTopDialog()) event.preventDefault();
}

/**
 * Global escape handler - only closes the topmost dialog
 */
function globalEscapeHandler(event: KeyboardEvent) {
  if (event.key !== 'Escape' || dialogStack.length === 0) return;

  // Find the dialog with the highest z-index
  const topDialog = dialogStack.reduce((top, current) =>
    current.zIndex > top.zIndex ? current : top
  );

  // Close only the topmost dialog
  topDialog.onClose();

  // Prevent the event from propagating to other handlers
  event.stopPropagation();
}

// Global listener is added once when first dialog opens
let globalListenerActive = false;

function ensureGlobalListener() {
  if (!globalListenerActive && typeof document !== 'undefined') {
    document.addEventListener('keydown', globalEscapeHandler, { capture: true });
    window.addEventListener('aglit-native-back', nativeBackHandler);
    globalListenerActive = true;
  }
}

function removeGlobalListenerIfEmpty() {
  if (globalListenerActive && dialogStack.length === 0 && typeof document !== 'undefined') {
    document.removeEventListener('keydown', globalEscapeHandler, { capture: true });
    window.removeEventListener('aglit-native-back', nativeBackHandler);
    globalListenerActive = false;
  }
}

/**
 * Hook to close a dialog on Escape key press.
 * When multiple dialogs are open, only the topmost (highest z-index) closes.
 *
 * @param isOpen - Whether the dialog is currently open
 * @param onClose - Callback to close the dialog
 * @param zIndex - Optional z-index for stacking order (defaults to 100002)
 */
export function useEscapeToClose(
  isOpen: boolean,
  onClose: () => void,
  zIndex: number = 100002
): void {
  const dialogIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      // If dialog just closed, remove from stack
      if (dialogIdRef.current) {
        const idx = dialogStack.findIndex(d => d.id === dialogIdRef.current);
        if (idx !== -1) {
          dialogStack.splice(idx, 1);
        }
        dialogIdRef.current = null;
        removeGlobalListenerIfEmpty();
      }
      return;
    }

    // Dialog is opening - assign an ID and add to stack
    if (!dialogIdRef.current) {
      dialogIdRef.current = `dialog-${nextDialogId++}`;
    }

    const id = dialogIdRef.current;

    // Remove any existing entry for this dialog (in case zIndex or onClose changed)
    const existingIdx = dialogStack.findIndex(d => d.id === id);
    if (existingIdx !== -1) {
      dialogStack.splice(existingIdx, 1);
    }

    // Add to stack
    dialogStack.push({ id, zIndex, onClose });

    // Ensure global listener is active
    ensureGlobalListener();

    return () => {
      // Cleanup on unmount
      const idx = dialogStack.findIndex(d => d.id === id);
      if (idx !== -1) {
        dialogStack.splice(idx, 1);
      }
      removeGlobalListenerIfEmpty();
    };
  }, [isOpen, onClose, zIndex]);
}
