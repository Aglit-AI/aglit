import { Check, Copy, Download } from 'lucide-react';

import { Dialog } from '../Dialog';

interface SessionViewerExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  exportJson: string | null;
  copyStatus: 'idle' | 'copied' | 'error';
  onDownload: () => void;
  onCopy: () => void;
  sessionId?: string | null;
}

export function SessionViewerExportDialog({
  isOpen,
  onClose,
  exportJson,
  copyStatus,
  onDownload,
  onCopy,
  sessionId,
}: SessionViewerExportDialogProps) {
  const displaySessionId = sessionId ?? 'Unavailable';
  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Export Session" maxWidth="4xl">
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-sm text-blue-100/80">
            Copy the session ID or download a JSON snapshot.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-blue-200/70">
            Session ID
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 rounded-lg border border-blue-400/20 bg-slate-950/60 px-3 py-2">
              <code className="block truncate font-mono text-sm text-blue-100/90">
                {displaySessionId}
              </code>
            </div>
            <button
              type="button"
              onClick={onCopy}
              className={`inline-flex items-center gap-2 rounded-lg border border-blue-400/30 px-4 py-2 text-sm font-semibold transition-all ${
                copyStatus === 'copied'
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : copyStatus === 'error'
                    ? 'bg-rose-500/20 text-rose-200'
                    : 'bg-slate-900/40 text-blue-100 hover:bg-slate-800/60'
              }`}
            >
              {copyStatus === 'copied' ? <Check size={16} /> : <Copy size={16} />}
              {copyStatus === 'copied'
                ? 'Copied!'
                : copyStatus === 'error'
                  ? 'Copy Failed'
                  : 'Copy Session ID'}
            </button>
          </div>
        </div>
        {exportJson ? (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_32px_rgba(59,130,246,0.55)] transition-all"
            >
              <Download size={16} />
              Download JSON
            </button>
            <p className="text-xs text-blue-100/70">
              JSON includes messages, tool executions, and metadata for archival purposes.
            </p>
          </div>
        ) : (
          <p className="text-sm text-blue-100/80">Session data is not available to export.</p>
        )}
      </div>
    </Dialog>
  );
}
