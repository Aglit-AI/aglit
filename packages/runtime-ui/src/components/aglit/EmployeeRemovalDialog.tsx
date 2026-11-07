import { Dialog } from '../Dialog';

export function EmployeeRemovalDialog({
  name, removalKind = 'registration', busy, error, onConfirm, onCancel,
}: {
  name: string;
  removalKind?: 'registration' | 'computer-data';
  busy: boolean;
  error?: string;
  onConfirm(): void;
  onCancel(): void;
}) {
  return (
    <Dialog
      isOpen
      title={`Remove ${name}?`}
      onClose={() => { if (!busy) onCancel(); }}
      showCloseButton={!busy}
      showHeaderIcon={false}
      fullScreenOnCompact={false}
      compactNavigation={false}
      overlayClassName="employee-removal-overlay"
      footerClassName="px-6 py-4"
      footer={<div className="flex justify-end gap-3">
        <button type="button" disabled={busy} onClick={onCancel}
          className="min-h-11 rounded-lg border border-neutral-200 px-4 text-sm font-medium text-neutral-950 hover:bg-neutral-50 disabled:opacity-50">Cancel</button>
        <button type="button" disabled={busy} onClick={onConfirm}
          className="min-h-11 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">{busy ? 'Removing…' : 'Remove'}</button>
      </div>}
    >
      <p className="text-sm leading-relaxed text-neutral-600">
        {removalKind === 'registration'
          ? `Remove ${name} and disconnect its remote access? Files, chats, and saved computer data will be kept.`
          : `Permanently delete ${name} and its files, chats, browser data, and saved assets? This cannot be undone.`}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </Dialog>
  );
}
