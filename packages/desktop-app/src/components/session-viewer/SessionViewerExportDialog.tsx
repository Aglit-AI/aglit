import { Dialog } from '../Dialog';
import { Check, Copy, Download } from 'lucide-react';

interface SessionViewerExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  exportJson: string | null;
  copyStatus: 'idle' | 'copied' | 'error';
  onDownload: () => void;
  onCopy: () => void;
}

export function SessionViewerExportDialog({
  isOpen,
  onClose,
  exportJson,
  copyStatus,
  onDownload,
  onCopy,
}: SessionViewerExportDialogProps) {
  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Export Session" maxWidth="4xl">
      {exportJson ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-blue-100/80">
            Download or copy a JSON snapshot of this session, including messages, tool executions,
            and metadata.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_32px_rgba(59,130,246,0.55)] transition-all"
            >
              <Download size={16} />
              Download JSON
            </button>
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
                  : 'Copy to Clipboard'}
            </button>
          </div>
          <div className="rounded-lg border border-blue-400/20 bg-slate-950/60">
            <pre className="max-h-[400px] overflow-auto whitespace-pre-wrap p-4 text-xs text-blue-100/90">
              {exportJson}
            </pre>
          </div>
        </div>
      ) : (
        <p className="text-sm text-blue-100/80">Session data is not available to export.</p>
      )}
    </Dialog>
  );
}
