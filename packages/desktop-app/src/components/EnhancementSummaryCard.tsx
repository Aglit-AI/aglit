import { Clock, Sparkles } from 'lucide-react';
import React, { useMemo } from 'react';

interface EnhancementSummaryCardProps {
  title?: string;
  name: string;
  version?: number | null;
  description?: string | null;
  updatedAt?: string | null;
  recentVersion?: number | null;
  recentUpdateAt?: number | null;
  className?: string;
}

const formatTimestamp = (value: string | null | undefined): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleString();
};

const formatVersion = (version?: number | null): string => {
  if (typeof version === 'number' && Number.isFinite(version)) {
    return `v${version}`;
  }
  return 'Unversioned';
};

export function EnhancementSummaryCard({
  title = 'Enhancing Agent',
  name,
  version,
  description,
  updatedAt,
  recentVersion,
  recentUpdateAt,
  className = ''
}: EnhancementSummaryCardProps) {
  const showRecentUpdate = useMemo(() => {
    if (!recentVersion || !recentUpdateAt) {
      return false;
    }
    const elapsed = Date.now() - recentUpdateAt;
    return elapsed >= 0 && elapsed < 15_000;
  }, [recentVersion, recentUpdateAt]);

  const formattedUpdatedAt = useMemo(() => formatTimestamp(updatedAt), [updatedAt]);
  const versionLabel = formatVersion(version);

  return (
    <div
      className={`rounded-2xl border border-cyan-400/30 bg-slate-900/40 px-5 py-5 shadow-[0_0_35px_rgba(8,145,178,0.25)] ${className}`}
    >
      <div className="flex items-center justify-between gap-3 text-[10px] uppercase tracking-widest text-cyan-100/70">
        <span className="font-semibold text-cyan-200/80">{title}</span>
        <span className="font-mono text-xs text-cyan-100">{versionLabel}</span>
      </div>

      <div className="mt-2 text-lg font-semibold text-white leading-snug">
        {name}
      </div>

      {description ? (
        <p className="mt-3 text-xs leading-relaxed text-cyan-100/80 whitespace-pre-line max-h-28 overflow-y-auto">
          {description}
        </p>
      ) : (
        <p className="mt-3 text-xs text-cyan-100/60">
          No description provided yet.
        </p>
      )}

      {showRecentUpdate ? (
        <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-medium text-emerald-200">
          <Sparkles className="h-3.5 w-3.5 text-emerald-300 animate-pulse" />
          <span>Updated to v{recentVersion} just now</span>
        </div>
      ) : formattedUpdatedAt ? (
        <div className="mt-4 flex items-center gap-2 text-[11px] text-cyan-200/70">
          <Clock className="h-3.5 w-3.5" />
          <span>Last updated {formattedUpdatedAt}</span>
        </div>
      ) : null}
    </div>
  );
}

