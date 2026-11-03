import { Dialog } from '../../Dialog';

/** Keep the settings click visible while its section bundle loads. */
export function AgentSettingsLoadingDialog({ onClose }: { onClose(): void }) {
  return <Dialog isOpen onClose={onClose} title="Agent Settings" maxWidth="3xl" zIndex={100015}>
    <p role="status" aria-live="polite" className="p-5 text-sm text-neutral-500">Opening settings…</p>
  </Dialog>;
}
