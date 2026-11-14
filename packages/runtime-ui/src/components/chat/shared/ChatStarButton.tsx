import { Star } from 'lucide-react';

export function ChatStarButton({
  title,
  starred,
  disabled,
  onToggle,
  overlay = false,
  compact = false,
  inverted = false,
}: {
  title: string;
  starred: boolean;
  disabled?: boolean;
  onToggle: () => void;
  overlay?: boolean;
  compact?: boolean;
  inverted?: boolean;
}) {
  const label = `${starred ? 'Unstar' : 'Star'} ${title || 'chat'}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={starred}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      className={`flex ${compact ? 'h-6 w-6' : 'h-11 w-11'} shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${compact ? 'disabled:opacity-100' : 'disabled:opacity-40'} ${overlay ? 'absolute right-0 top-0 z-10 items-start justify-end rounded-[10px] p-1' : 'items-center justify-center rounded-lg'} ${starred ? `text-amber-600 ${overlay ? '' : 'hover:bg-amber-50'}` : `${inverted ? 'text-neutral-300' : compact ? 'text-neutral-600' : 'text-neutral-400'} ${overlay ? '' : inverted ? 'hover:bg-white/10 hover:text-white' : `hover:bg-neutral-100 ${compact ? 'hover:text-neutral-950' : 'hover:text-neutral-700'}`}`}`}
    >
      <span
        className={
          overlay
            ? 'flex h-6 w-6 items-center justify-center rounded-full bg-white/95 shadow-sm'
            : undefined
        }
      >
        <Star
          size={overlay || compact ? 14 : 17}
          fill={starred ? 'currentColor' : 'none'}
          aria-hidden="true"
        />
      </span>
    </button>
  );
}
