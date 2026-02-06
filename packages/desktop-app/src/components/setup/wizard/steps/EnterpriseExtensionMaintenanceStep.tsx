type EnterpriseExtensionMaintenanceStepProps = {
  isWindows: boolean;
  isDownloading: boolean;
  statusNote: string | null;
  onDownloadExtension: () => void;
  onOpenExtensionsPage: () => void;
  onCopyExtensionsUrl: () => void;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  onRefreshStatus: () => void;
};

export function EnterpriseExtensionMaintenanceStep({
  isWindows,
  isDownloading,
  statusNote,
  onDownloadExtension,
  onOpenExtensionsPage,
  onCopyExtensionsUrl,
  onOpenDetails,
  onCopyDetails,
  onRefreshStatus,
}: EnterpriseExtensionMaintenanceStepProps) {
  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Enterprise extension maintenance</p>
        <p className="mt-1 text-slate-300">
          Optional tools for managed environments and unpacked extension workflows.
        </p>
      </div>

      {statusNote ? (
        <div className="rounded-lg border border-blue-400/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-100">
          {statusNote}
        </div>
      ) : null}

      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
        <li>Unpacked setup for enterprise environments.</li>
        <li>Reconnect when extension is installed but offline.</li>
        <li>Reload to apply bundled extension updates.</li>
      </ul>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onDownloadExtension}
          disabled={isDownloading}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-3 py-1.5 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isDownloading ? 'Downloading…' : 'Download extension bundle'}
        </button>
        {!isWindows ? (
          <button
            type="button"
            onClick={onOpenExtensionsPage}
            className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
          >
            Open chrome://extensions
          </button>
        ) : null}
        <button
          type="button"
          onClick={onCopyExtensionsUrl}
          className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
        >
          Copy chrome://extensions
        </button>
      </div>

      <div className="mt-auto flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onOpenDetails}
          className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
        >
          Open extension details
        </button>
        <button
          type="button"
          onClick={onCopyDetails}
          className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
        >
          Copy details link
        </button>
        <button
          type="button"
          onClick={onRefreshStatus}
          className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
        >
          Refresh status
        </button>
      </div>
    </div>
  );
}
