import { memo } from 'react';

import { Building, Building2, ChevronRight, Users } from 'lucide-react';

interface ListCardProps {
  id: string;
  title: string;
  description?: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  actionLabel?: string;
  isActive?: boolean;
  /** Badges to display above the description (e.g., tool operations) */
  badges?: string[];
}

/**
 * Reusable list card - matches HomePage "Build Agents/Tools" card design
 * Black background with sky blue accents
 */
export const ListCard = memo(function ListCard({
  id: _id,
  title,
  description,
  icon,
  onClick,
  actionLabel = 'Configure',
  isActive = false,
  badges,
}: ListCardProps) {
  const displayDescription = description
    ? `${description.slice(0, 120)}${description.length > 120 ? '…' : ''}`
    : null;

  const resolveBadgeIcon = (badge: string) => {
    if (badge.startsWith('Company ')) {
      return <Building2 className="h-3 w-3" />;
    }
    if (badge.startsWith('Org ')) {
      return <Building className="h-3 w-3" />;
    }
    if (badge.startsWith('Team ')) {
      return <Users className="h-3 w-3" />;
    }
    return null;
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex h-full w-full flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-4 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
    >
      <div className="flex items-center gap-2 mb-2">
        {icon && <span className="text-slate-50">{icon}</span>}
        <span className="text-sm font-semibold text-slate-50 line-clamp-1">{title}</span>
        {isActive && (
          <span className="relative ml-auto inline-flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center">
            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
          </span>
        )}
      </div>
      {badges && badges.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {badges.map((badge, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1 rounded-md bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 ring-1 ring-inset ring-slate-700/50"
            >
              {resolveBadgeIcon(badge)}
              {badge}
            </span>
          ))}
        </div>
      )}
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
});
