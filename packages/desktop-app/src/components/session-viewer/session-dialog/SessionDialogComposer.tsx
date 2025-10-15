import { RefreshCcw, Send } from 'lucide-react';

type SessionDialogComposerProps = {
  message: string;
  onChange: (value: string) => void;
  onSend: () => void;
  canSend: boolean;
  loading: boolean;
  placeholder: string;
};

export function SessionDialogComposer({
  message,
  onChange,
  onSend,
  canSend,
  loading,
  placeholder,
}: SessionDialogComposerProps) {
  const rows = message ? Math.min(message.split('\n').length + 1, 6) : 3;

  return (
    <footer className="border-t border-slate-800/70 px-6 py-4">
      <div className="flex items-end gap-3">
        <textarea
          value={message}
          onChange={event => onChange(event.target.value)}
          disabled={loading}
          rows={rows}
          placeholder={placeholder}
          className="min-h-[60px] flex-1 resize-none rounded-2xl border border-slate-700/60 bg-slate-900/70 px-4 py-3 text-sm text-slate-100 shadow-inner focus:border-slate-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={onSend}
          disabled={!canSend}
          className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-sky-500 text-white shadow transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700"
        >
          {loading ? <RefreshCcw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
    </footer>
  );
}
