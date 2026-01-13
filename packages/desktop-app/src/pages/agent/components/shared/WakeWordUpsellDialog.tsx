import { Mic, Sparkles } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';

interface WakeWordUpsellDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onEnable: () => void;
  onOpenSettings?: () => void;
}

export function WakeWordUpsellDialog({
  isOpen,
  onClose,
  onEnable,
  onOpenSettings,
}: WakeWordUpsellDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Enable Smart Summon"
      description="Turn on wake words to summon an agent hands-free."
    >
      <div className="space-y-4 text-sm text-slate-200">
        <p>
          Smart Summon listens for your agent's wake word and opens a voice window instantly, so you
          can keep working without clicking around.
        </p>
        <div className="rounded-xl border border-slate-700/60 bg-slate-900/60 p-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10 text-sky-300">
              <Mic size={16} />
            </span>
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-100">What you get</p>
              <ul className="space-y-1 text-xs text-slate-300">
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  Say the wake word to open a new voice window.
                </li>
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  Use your own phrases per agent for faster access.
                </li>
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  Keep the mic active while listening for summons.
                </li>
              </ul>
            </div>
          </div>
        </div>
        <p className="text-xs text-slate-400">
          You can turn this off anytime in Settings → System.
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800/70">
          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-lg border border-slate-700/60 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800/60"
            >
              Open settings
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700/60 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800/60"
          >
            Not now
          </button>
          <button
            type="button"
            onClick={onEnable}
            className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-400"
          >
            Enable wake word
          </button>
        </div>
      </div>
    </Dialog>
  );
}
