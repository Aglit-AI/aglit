import { Star } from 'lucide-react';

export function ChatStarButton({
  title,
  starred,
  disabled,
  onToggle,
}: {
  title: string;
  starred: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const label = `${starred ? 'Unstar' : 'Star'} ${title || 'chat'}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={starred}
      disabled={disabled}
      onClick={onToggle}
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40 ${starred ? 'text-amber-600 hover:bg-amber-50' : 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700'}`}
    >
      <Star size={17} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  );
}
