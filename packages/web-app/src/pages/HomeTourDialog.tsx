import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function HomeTourDialog({ title, id, children, onDismiss, closeLabel = 'Close preview' }: {
  title: string;
  id: string;
  children: ReactNode;
  onDismiss: () => void;
  closeLabel?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} id={id} className="tour-stream-dialog" aria-labelledby={id + '-title'}
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}>
      <div className="tour-stream-dialog-inner">
        <header>
          <h4 id={id + '-title'}>{title}</h4>
          <button type="button" aria-label={closeLabel} onClick={onDismiss}><X size={17} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
