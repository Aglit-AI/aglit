import { ChevronRight } from 'lucide-react';

export interface ListCardProps {
  id: string;
  title: string;
  description?: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  actionLabel?: string;
}

/**
 * Reusable list card - matches HomePage "Build Agents/Tools" card design
 * Black background with sky blue accents
 */
export function ListCard({
  id,
  title,
  description,
  icon,
  onClick,
  actionLabel = 'Configure',
}: ListCardProps) {
  const displayDescription = description
    ? `${description.slice(0, 120)}${description.length > 120 ? '…' : ''}`
    : null;

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex h-full w-full flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-4 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
    >
      <div className="flex items-center gap-2 mb-2">
        {icon && <span className="text-slate-50">{icon}</span>}
        <span className="text-sm font-semibold text-slate-50 line-clamp-1">{title}</span>
      </div>
      {displayDescription && (
        <p className="text-xs text-slate-400 mb-3 line-clamp-2 leading-relaxed">
          {displayDescription}
        </p>
      )}
      <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100 self-start">
        <span>{actionLabel}</span>
        <ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" />
      </div>
    </button>
  );
}
