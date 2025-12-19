import { useEffect } from 'react';

export function useEscapeToClose(isOpen: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    const listenerOptions: AddEventListenerOptions = { capture: true };
    document.addEventListener('keydown', handleEscape, listenerOptions);

    return () => {
      document.removeEventListener('keydown', handleEscape, listenerOptions);
    };
  }, [isOpen, onClose]);
}
