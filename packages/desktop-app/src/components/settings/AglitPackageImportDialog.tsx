import { useMemo, useState } from 'react';

import { AlertOctagon, Download } from 'lucide-react';

import { Dialog } from '../Dialog';

interface AglitPackageImportDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const splitPaths = (rawValue: string): string[] =>
  rawValue
    .split(/\r?\n|,/)
    .map(value => value.trim())
    .filter(Boolean);

export function AglitPackageImportDialog({ isOpen, onClose }: AglitPackageImportDialogProps) {
  const [pathsInput, setPathsInput] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const parsedPaths = useMemo(() => splitPaths(pathsInput), [pathsInput]);
  const hasPaths = parsedPaths.length > 0;

  return (
    <Dialog isOpen={isOpen} onClose={onClose} maxWidth="lg" title="Import Aglit Packages">
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-600/40 bg-slate-800/40 p-4">
          <div className="mb-2 flex items-center gap-2 text-slate-100">
            <Download size={16} className="text-cyan-300" />
            <span className="text-sm font-medium">Package Paths</span>
          </div>
          <p className="mb-3 text-xs text-slate-400">
            Enter one path per line. Comma-separated values are also supported.
          </p>
          <textarea
            value={pathsInput}
            onChange={event => {
              setSubmitted(false);
              setPathsInput(event.target.value);
            }}
            placeholder={`C:\\packages\\bundle-v1\nD:\\releases\\bundle-v2`}
            className="h-32 w-full resize-y rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-2 text-xs text-slate-100 outline-none transition-colors focus:border-cyan-500/60"
          />
        </div>

        {submitted ? (
          hasPaths ? (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              Package import wiring is not available in this build yet. Parsed {parsedPaths.length}{' '}
              path{parsedPaths.length === 1 ? '' : 's'}.
            </div>
          ) : (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              Add at least one package path before importing.
            </div>
          )
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <AlertOctagon size={12} />
            Import execution is disabled until backend handlers are wired.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800/70"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => setSubmitted(true)}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3 py-1.5 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-500/30"
            >
              Import
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
