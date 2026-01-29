import { memo, useMemo, useState } from 'react';

import { ChevronLeft, ChevronRight } from 'lucide-react';

type VoiceChatFollowUpPanelProps = {
  phrases: string[];
  onSelect: (phrase: string) => void;
};

const CHOICES_PER_PAGE = 3;

export const VoiceChatFollowUpPanel = memo(function VoiceChatFollowUpPanel({
  phrases,
  onSelect,
}: VoiceChatFollowUpPanelProps) {
  const [choicePage, setChoicePage] = useState(0);
  const totalPages = useMemo(() => Math.ceil(phrases.length / CHOICES_PER_PAGE), [phrases.length]);
  const pageItems = useMemo(() => {
    const startIdx = choicePage * CHOICES_PER_PAGE;
    return phrases.slice(startIdx, startIdx + CHOICES_PER_PAGE);
  }, [choicePage, phrases]);

  if (phrases.length === 0) {
    return null;
  }

  return (
    <div className="mx-2 mb-2 flex justify-end">
      <div className="pointer-events-auto flex flex-col gap-1 w-44 shrink-0">
        <div className="relative">
          {/* Left floating arrow */}
          {totalPages > 1 && choicePage > 0 ? (
            <button
              type="button"
              onClick={() => setChoicePage(prev => prev - 1)}
              className="absolute -left-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-l-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-l border-y border-slate-600/40 transition-colors"
            >
              <ChevronLeft className="w-4 h-4 text-slate-400" />
            </button>
          ) : null}

          {/* Choice buttons */}
          <div className="flex flex-col gap-1.5">
            {pageItems.map((phrase, index) => (
              <button
                key={`${phrase}-${index}`}
                type="button"
                onClick={() => onSelect(phrase)}
                className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                style={{ background: 'linear-gradient(135deg, #06b6d4, #0891b2)' }}
                title={phrase}
              >
                <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-left text-sm font-medium text-cyan-200 whitespace-normal break-words">
                  {choicePage * CHOICES_PER_PAGE + index + 1}. {phrase}
                </div>
              </button>
            ))}
          </div>

          {/* Right floating arrow */}
          {totalPages > 1 && choicePage < totalPages - 1 ? (
            <button
              type="button"
              onClick={() => setChoicePage(prev => prev + 1)}
              className="absolute -right-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-r-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-r border-y border-slate-600/40 transition-colors"
            >
              <ChevronRight className="w-4 h-4 text-slate-400" />
            </button>
          ) : null}

          {/* Page indicator dots */}
          {totalPages > 1 ? (
            <div className="flex justify-center gap-2 mt-2">
              {Array.from({ length: totalPages }).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setChoicePage(i)}
                  className={`w-2.5 h-2.5 rounded-full transition-all ${
                    i === choicePage
                      ? 'bg-cyan-400 scale-110 ring-2 ring-cyan-400/50'
                      : 'bg-slate-500 hover:bg-slate-400'
                  }`}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
