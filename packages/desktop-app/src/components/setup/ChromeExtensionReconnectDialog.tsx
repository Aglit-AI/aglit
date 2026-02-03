import { Dialog } from '../Dialog';

type ChromeExtensionReconnectDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  isWindows: boolean;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  onRetry: () => void;
};

export function ChromeExtensionReconnectDialog({
  isOpen,
  onClose,
  isWindows,
  onOpenDetails,
  onCopyDetails,
  onRetry,
}: ChromeExtensionReconnectDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Reconnect the Aglit Chrome Extension"
      maxWidth="lg"
    >
      <div className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">
          The extension is installed, but it isn&rsquo;t connected. Reload the extension to restore
          the native messaging link.
        </p>

        <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
          <p className="font-semibold text-blue-100">Reload the extension</p>
          <p className="mt-2 leading-relaxed">
            Open the extension details page, confirm the extension is enabled, and press Reload.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {!isWindows && (
              <button
                type="button"
                onClick={onOpenDetails}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
              >
                Open extension details
              </button>
            )}
            <button
              type="button"
              onClick={onCopyDetails}
              className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
            >
              Copy details link
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100"
          >
            Not now
          </button>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30"
          >
            Retry connection
          </button>
        </div>
      </div>
    </Dialog>
  );
}
