import { useTypedTranslation } from '@/i18n';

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
}

export function EvaluationFeedbackTable({
  entries,
  versionFallback,
  totalEntries,
  page,
  pageSize,
  onPageChange,
  onOpenDetails,
}: EvaluationFeedbackTableProps) {
  const { t } = useTypedTranslation();
  const totalPages = Math.ceil(totalEntries / pageSize);
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, totalEntries);

  return (
    <DetailSectionCard
      title={t('agents.evaluation.feedbackTable.title')}
      description={t('agents.evaluation.feedbackTable.description')}
    >
      <div className="overflow-x-auto rounded-2xl border border-slate-800/60 bg-slate-950/40">
        <table className="min-w-full text-sm text-slate-200">
          <thead className="bg-slate-900/60 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
            <tr>
              <th className="px-4 py-3 text-left font-semibold">
                {t('agents.evaluation.feedbackTable.columns.feedback')}
              </th>
              <th className="px-4 py-3 text-left font-semibold">
                {t('agents.evaluation.feedbackTable.columns.score')}
              </th>
              <th className="px-4 py-3 text-left font-semibold">
                {t('agents.evaluation.feedbackTable.columns.timestamp')}
              </th>
              <th className="px-4 py-3 text-left font-semibold">
                {t('agents.evaluation.feedbackTable.columns.version')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {entries.map(entry => {
              return (
                <tr
                  key={entry.id}
                  onClick={() => onOpenDetails(entry)}
                  className="bg-transparent transition-colors hover:bg-slate-900/50 cursor-pointer"
                >
                  <td className="px-4 py-4 align-top text-xs text-slate-100 min-w-[280px] max-w-[520px]">
                    {entry.feedback ? (
                      <div className="line-clamp-2 leading-relaxed whitespace-pre-wrap text-slate-200">
                        {entry.feedback}
                      </div>
                    ) : (
                      <span className="text-slate-500">
                        {t('agents.evaluation.feedbackTable.noFeedbackProvided')}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-4 align-top text-xs whitespace-nowrap">
                    {typeof entry.score === 'number' ? (
                      <span
                        className={`font-medium ${
                          entry.score >= 0.7
                            ? 'text-emerald-400'
                            : entry.score >= 0.4
                              ? 'text-amber-400'
                              : 'text-red-400'
                        }`}
                      >
                        {Math.round(entry.score * 100)}%
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-4 py-4 align-top text-xs text-slate-400 whitespace-nowrap">
                    {entry.completedAt
                      ? new Date(entry.completedAt).toLocaleString()
                      : t('common.status.unknown')}
                  </td>
                  <td className="px-4 py-4 align-top text-xs text-slate-400 whitespace-nowrap">
                    {entry.agentVersion || versionFallback || 'v1.0'}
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
            {t('agents.evaluation.feedbackTable.showingRange', {
              start,
              end,
              total: totalEntries,
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onPageChange(Math.max(1, page - 1))}
              disabled={page === 1}
              className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-3 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t('common.action.previous')}
            </button>
            <span className="text-xs text-slate-400">
              {t('agents.evaluation.feedbackTable.pageOf', { page, total: totalPages })}
            </span>
            <button
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              disabled={page === totalPages}
              className="inline-flex items-center gap-1 rounded-full border border-slate-700/60 px-3 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('common.action.next')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </DetailSectionCard>
  );
}
