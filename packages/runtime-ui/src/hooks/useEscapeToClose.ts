import { useEffect, useRef, useSyncExternalStore } from 'react';

interface DialogEntry {
  zIndex: number;
  onClose: () => void;
  sheetRoot?: HTMLElement | null;
}

const dialogStack: DialogEntry[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// At equal z-index, CSS paints sibling portals in document order.
function compareLayers(a: DialogEntry, b: DialogEntry): number {
  if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
  if (a.sheetRoot && b.sheetRoot && a.sheetRoot !== b.sheetRoot) {
    const position = a.sheetRoot.compareDocumentPosition(b.sheetRoot);
    if (!(position & Node.DOCUMENT_POSITION_DISCONNECTED)) {
      return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    }
  }
  return dialogStack.indexOf(a) - dialogStack.indexOf(b);
}

/** True while any menu, popover or dialog registered here is open. */
export function hasOpenEscapeLayer(): boolean {
  return dialogStack.length > 0;
}

export function closeTopDialog(): boolean {
  if (!dialogStack.length) return false;
  dialogStack.reduce((top, entry) => compareLayers(top, entry) < 0 ? entry : top).onClose();
  return true;
}

function handleNativeBack(event: Event) {
  if (closeTopDialog()) event.preventDefault();
}

function handleEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && closeTopDialog()) event.stopPropagation();
}

/** Register once per open layer. The returned depth counts mobile sheets above it. */
export function useEscapeToClose(
  isOpen: boolean,
  onClose: () => void,
  zIndex = 100002,
  sheetRoot?: React.RefObject<HTMLDivElement | null>
): number {
  const close = useRef(onClose);
  close.current = onClose;
  const active = useRef<DialogEntry | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const entry = { zIndex, onClose: () => close.current(), sheetRoot: sheetRoot?.current };
    active.current = entry;
    dialogStack.push(entry);
    if (dialogStack.length === 1) {
      document.addEventListener('keydown', handleEscape, true);
      window.addEventListener('aglit-native-back', handleNativeBack);
    }
    listeners.forEach(listener => listener());
    return () => {
      dialogStack.splice(dialogStack.indexOf(entry), 1);
      active.current = null;
      if (!dialogStack.length) {
        document.removeEventListener('keydown', handleEscape, true);
        window.removeEventListener('aglit-native-back', handleNativeBack);
      }
      listeners.forEach(listener => listener());
    };
  }, [isOpen, zIndex, sheetRoot]);

  return useSyncExternalStore(subscribe, () => {
    const entry = active.current;
    if (!entry?.sheetRoot) return 0;
    return dialogStack.filter(other => other.sheetRoot && compareLayers(other, entry) > 0).length;
  }, () => 0);
}
