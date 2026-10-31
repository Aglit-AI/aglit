import React from 'react';

import { ChevronLeft, ChevronRight } from 'lucide-react';

interface NewChatHeroProps {
  agentDisplayName: string;
  agentDescription: string;
  onSelectPreviousAgent?: (() => void) | null;
  onSelectNextAgent?: (() => void) | null;
}

export const NewChatHero = React.memo(function NewChatHero({
  agentDisplayName,
  agentDescription,
  onSelectPreviousAgent = null,
  onSelectNextAgent = null,
}: NewChatHeroProps) {
  const canCycleAgents = Boolean(onSelectPreviousAgent && onSelectNextAgent);
  return (
    <div className="mb-5">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {canCycleAgents ? (
            <button
              type="button"
              aria-label="Previous assistant"
              onClick={() => onSelectPreviousAgent?.()}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-black/5 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          ) : null}
          <h1 className="text-[30px] font-semibold tracking-[-0.04em] text-slate-900 dark:text-white">
            {`Chat with ${agentDisplayName}`}
          </h1>
          {canCycleAgents ? (
            <button
              type="button"
              aria-label="Next assistant"
              onClick={() => onSelectNextAgent?.()}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-black/5 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
          {agentDescription}
        </p>
      </div>
    </div>
  );
});
