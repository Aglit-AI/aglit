import { ChevronLeft, ChevronRight } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import type { EvaluationEntry } from './AgentEvaluationTab';

interface EvaluationFeedbackTableProps {
  entries: EvaluationEntry[];
  versionFallback?: string;
  totalEntries: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onOpenDetails: (entry: EvaluationEntry) => void;
  onViewSession: (entry: EvaluationEntry) => void;
}

export function EvaluationFeedbackTable({
  entries,
  versionFallback,
  totalEntries,
  page,
  pageSize,
  onPageChange,
  onOpenDetails,
  onViewSession,
}: EvaluationFeedbackTableProps) {
  const totalPages = Math.ceil(totalEntries / pageSize);
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, totalEntries);

  return (
    <DetailSectionCard
      title="Evaluation Feedback"
      description="Review feedback quickly and open detailed evaluation context."
    >
      <div className="overflow-x-auto rounded-2xl border border-slate-800/60 bg-slate-950/40">
        <table className="min-w-full text-sm text-slate-200">
          <thead className="bg-slate-900/60 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
            <tr>
              <th className="px-4 py-3 text-left font-semibold">Feedback</th>
              <th className="px-4 py-3 text-left font-semibold">Timestamp</th>
              <th className="px-4 py-3 text-left font-semibold">Agent Version</th>
              <th className="px-4 py-3 text-left font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {entries.map(entry => {
              const canOpenSession = Boolean(entry.sessionId && entry.agentId);
              return (
                <tr
                  key={entry.id}
                  className="bg-transparent transition-colors hover:bg-slate-900/50"
                >
                  <td className="px-4 py-4 align-top text-xs text-slate-100 min-w-[280px] max-w-[520px]">
                    {entry.feedback ? (
                      <div className="line-clamp-3 leading-relaxed whitespace-pre-wrap text-slate-200">
                        {entry.feedback}
                      </div>
                    ) : (
                      <span className="text-slate-500">No feedback provided</span>
                    )}
                  </td>
                  <td className="px-4 py-4 align-top text-xs text-slate-400 whitespace-nowrap">
                    {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : 'Unknown'}
                  </td>
                  <td className="px-4 py-4 align-top text-xs text-slate-400 whitespace-nowrap">
                    {entry.agentVersion || versionFallback || 'v1.0'}
                  </td>
                  <td className="px-4 py-4 align-top">
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => onOpenDetails(entry)}
                        className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-sky-400/60 hover:text-white"
                      >
                        Details
                      </button>
                      <button
                        onClick={() => onViewSession(entry)}
                        disabled={!canOpenSession}
                        className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        View
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-800/60 bg-slate-950/50 px-4 py-3 text-xs text-slate-400">
          <div>
            Showing {start}–{end} of {totalEntries} evaluations
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onPageChange(Math.max(1, page - 1))}
              disabled={page === 1}
              className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-3 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Previous
            </button>
            <span className="text-xs text-slate-400">
              {page} of {totalPages}
            </span>
            <button
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              disabled={page === totalPages}
              className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-3 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </DetailSectionCard>
  );
}
