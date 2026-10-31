import React from 'react';

interface NewChatPromptPillsProps {
  phrases: string[];
  onSelect: (value: string) => void;
}

const MAX_VISIBLE_PHRASES = 5;

export const NewChatPromptPills = React.memo(function NewChatPromptPills({
  phrases,
  onSelect,
}: NewChatPromptPillsProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [isInteracting, setIsInteracting] = React.useState(false);
  const visiblePhrases = React.useMemo(
    () =>
      phrases
        .map(phrase => phrase.trim())
        .filter(Boolean)
        .slice(0, MAX_VISIBLE_PHRASES),
    [phrases]
  );
  const marqueePhrases = React.useMemo(
    () => (visiblePhrases.length > 1 ? [...visiblePhrases, ...visiblePhrases] : visiblePhrases),
    [visiblePhrases]
  );

  if (visiblePhrases.length === 0) {
    return null;
  }

  return (
    <div
      ref={scrollRef}
      className="mb-4 overflow-x-auto"
      onMouseEnter={() => setIsInteracting(true)}
      onMouseLeave={() => setIsInteracting(false)}
      onTouchStart={() => setIsInteracting(true)}
      onTouchEnd={() => setIsInteracting(false)}
      onWheel={event => {
        const container = scrollRef.current;
        if (!container) {
          return;
        }
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
          return;
        }
        container.scrollLeft += event.deltaY;
        if (event.cancelable) {
          event.preventDefault();
        }
      }}
    >
      <style>
        {`
          @keyframes new-chat-pills-loop {
            from {
              transform: translateX(0);
            }
            to {
              transform: translateX(-50%);
            }
          }
        `}
      </style>
      <div
        className="flex w-max items-center gap-2 pr-2"
        style={
          visiblePhrases.length > 1 && !isInteracting
            ? { animation: 'new-chat-pills-loop 220s linear infinite' }
            : undefined
        }
      >
        {marqueePhrases.map((phrase, index) => (
          <button
            key={`${phrase}-${index}`}
            type="button"
            onClick={() => onSelect(phrase)}
            className="shrink-0 rounded-full border border-slate-200/90 bg-white/88 px-3 py-2 text-sm font-medium text-slate-600 shadow-[0_10px_25px_rgba(15,23,42,0.06)] transition-colors hover:border-sky-300/70 hover:bg-sky-50 hover:text-slate-900 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-200 dark:hover:border-sky-400/60 dark:hover:bg-slate-900"
          >
            <span className="italic">{`"${phrase}"`}</span>
          </button>
        ))}
      </div>
    </div>
  );
});
