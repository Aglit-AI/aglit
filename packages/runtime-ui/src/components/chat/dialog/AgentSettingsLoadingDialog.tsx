import { Dialog } from '../../Dialog';

/** Keep the settings click visible while its section bundle loads. */
export function AgentSettingsLoadingDialog({ onClose, title = 'Employee Settings' }: { onClose(): void; title?: string }) {
  return <Dialog isOpen onClose={onClose} title={title} maxWidth="3xl" zIndex={100015}>
    <p role="status" aria-live="polite" className="p-5 text-sm text-neutral-500">Opening settings…</p>
  </Dialog>;
}
