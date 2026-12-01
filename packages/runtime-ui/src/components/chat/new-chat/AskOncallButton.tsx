import { Bot } from 'lucide-react';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';

/** Example requests shown as phrase cards in a new Ask Oncall chat. */
export const ASK_ONCALL_PHRASES = [
  'Can you verify the recently completed tasks, progress tasks forward, and approve or reject the asks?',
  'Can you create multiple commits for all changes on the local branch with our guide format and review their changes?',
  'Can you unblock pipelines?',
  'Can you promote everything to prod?',
  'Can you summarize all the incidents in the past 7 days?',
] as const;

export const ASK_ONCALL_TITLE = 'Ask Oncall';

/** Show the Ask Oncall examples as phrase cards in a freshly created chat's timeline. */
export const seedAskOncallPhrases = (sessionId: string): void =>
  useVoiceSessionStore.getState().setTextTimelineExamplePhrases(sessionId, [...ASK_ONCALL_PHRASES]);

/** Pages place this at the right edge of their header, apart from their own controls. */
export function AskOncallButton({ busy = false, onClick, className = '' }: { busy?: boolean; onClick(): void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`${className} inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:cursor-wait disabled:opacity-60 sm:h-10`}
    >
      <Bot className="h-4 w-4" aria-hidden="true" />
      {busy ? 'Opening…' : ASK_ONCALL_TITLE}
    </button>
  );
}
