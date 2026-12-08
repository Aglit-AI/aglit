import type { ReactNode } from 'react';
import { Dialog } from '../../Dialog';

/** Keep the settings click visible while its section bundle loads. */
export function AgentSettingsLoadingDialog({ onClose, title = 'Employee Settings', headerIcon, status = 'Opening settings…' }: {
  onClose(): void; title?: string; headerIcon?: ReactNode; status?: string;
}) {
  return <Dialog isOpen onClose={onClose} title={title} headerIcon={headerIcon} maxWidth="3xl" zIndex={100015}>
    <p role="status" aria-live="polite" className="p-5 text-sm text-neutral-500">{status}</p>
  </Dialog>;
}
