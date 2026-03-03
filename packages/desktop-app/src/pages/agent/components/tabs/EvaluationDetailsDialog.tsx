import { useTypedTranslation } from '@/i18n';

import type { SessionMessage } from '@aglit-ai/types';
import { ExternalLink } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { FlexibleTabs } from '../../../../components/layouts/FlexibleTabs';
import type { EvaluationEntry } from './AgentEvaluationTab';

interface SessionErrorMap {
  [evaluationId: string]: {
    errorCount: number;
    errors: Array<{
      toolName: string;
      timestamp: Date;
      arguments: Record<string, any>;
      result: any;
    }>;
  };
}

interface EvaluationDetailsDialogProps {
  isOpen: boolean;
  entry: EvaluationEntry | null;
  lastUserRequest: SessionMessage | null;
  sessionErrors: SessionErrorMap;
  defaultAgentVersion?: string;
  detailsLoading: boolean;
  detailsError: string | null;
  activeTab: 'overview' | 'request' | 'scores' | 'errors';
  onTabChange: (tab: 'overview' | 'request' | 'scores' | 'errors') => void;
  onClose: () => void;
  onOpenChat?: (entry: EvaluationEntry) => void;
}

export function EvaluationDetailsDialog({
  isOpen,
  entry,
  lastUserRequest,
  sessionErrors,
  defaultAgentVersion,
  detailsLoading,
  detailsError,
  activeTab,
  onTabChange,
  onClose,
  onOpenChat,
}: EvaluationDetailsDialogProps) {
  const { t } = useTypedTranslation();
  const detailTabs: Array<{ id: string; name: string }> = [
    { id: 'overview', name: t('agents.evaluation.details.tabs.overview') },
    { id: 'request', name: t('agents.evaluation.details.tabs.request') },
    { id: 'scores', name: t('agents.evaluation.details.tabs.scores') },
    { id: 'errors', name: t('agents.evaluation.details.tabs.errors') },
  ];
  const canOpenChat = entry?.sessionId && entry?.agentId;
  const errors = entry ? sessionErrors[entry.id] : undefined;
  const hasErrors = errors && errors.errorCount > 0;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="4xl"
      headerContent={
        <div className="flex items-center justify-between px-4 sm:px-8 py-4 sm:py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <h2 className="text-lg sm:text-xl font-bold text-slate-100 truncate">
              {entry?.summary || t('agents.evaluation.details.title')}
            </h2>
          </div>
          {canOpenChat && onOpenChat && (
            <button
              onClick={() => onOpenChat(entry!)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 transition hover:border-sky-400/60 hover:bg-sky-500/30 flex-shrink-0 ml-4"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('agents.evaluation.details.openChat')}
            </button>
          )}
        </div>
      }
    >
      {entry ? (
        <div className="space-y-4">
          <FlexibleTabs
            tabs={detailTabs}
            activeTab={activeTab}
            onTabChange={tabId => onTabChange(tabId as typeof activeTab)}
            variant="pills"
            tone="glass"
          />

          <div className="min-h-[300px]">
            {activeTab === 'overview' && (
              <div className="space-y-4">
                {/* Feedback */}
                <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-4 space-y-2">
                  <div className="text-xs uppercase tracking-wide text-slate-400">
                    {t('agents.evaluation.details.labels.feedback')}
                  </div>
                  <p className="text-sm leading-relaxed text-slate-200">
                    {entry.feedback || t('agents.evaluation.details.noFeedback')}
                  </p>
                </div>

                {/* Metrics Grid */}
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                    <div className="text-xs uppercase tracking-wide text-slate-400">
                      {t('agents.evaluation.details.labels.score')}
                    </div>
                    <div
                      className={`mt-1 text-xl font-semibold ${
                        typeof entry.score === 'number'
                          ? entry.score >= 0.7
                            ? 'text-emerald-400'
                            : entry.score >= 0.4
                              ? 'text-amber-400'
                              : 'text-red-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {typeof entry.score === 'number' ? `${Math.round(entry.score * 100)}%` : '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                    <div className="text-xs uppercase tracking-wide text-slate-400">
                      {t('agents.evaluation.details.labels.version')}
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-200">
                      {entry.agentVersion || defaultAgentVersion || 'v1.0'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                    <div className="text-xs uppercase tracking-wide text-slate-400">
                      {t('agents.evaluation.details.labels.toolsUsed')}
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-200">
                      {entry.toolsUsedCount ?? entry.toolsUsed.length}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                    <div className="text-xs uppercase tracking-wide text-slate-400">
                      {t('agents.evaluation.details.labels.completed')}
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-200">
                      {entry.completedAt
                        ? new Date(entry.completedAt).toLocaleDateString()
                        : t('common.status.unknown')}
                    </div>
                  </div>
                </div>

                {/* Session Metrics */}
                {(entry.thinkingChainCount !== undefined ||
                  entry.sessionDurationSeconds !== undefined) && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    {entry.thinkingChainCount !== undefined && (
                      <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                        <div className="text-xs uppercase tracking-wide text-slate-400">
                          {t('agents.evaluation.details.labels.chainOfThought')}
                        </div>
                        <div className="mt-1 text-sm font-medium text-slate-200">
                          {t('agents.evaluation.details.stepCount', {
                            count: entry.thinkingChainCount,
                          })}
                        </div>
                      </div>
                    )}
                    {entry.sessionDurationSeconds !== undefined && (
                      <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                        <div className="text-xs uppercase tracking-wide text-slate-400">
                          {t('agents.evaluation.details.labels.duration')}
                        </div>
                        <div className="mt-1 text-sm font-medium text-slate-200">
                          {entry.sessionDurationSeconds >= 60
                            ? `${(entry.sessionDurationSeconds / 60).toFixed(1)}m`
                            : `${entry.sessionDurationSeconds}s`}
                        </div>
                      </div>
                    )}
                    {entry.stoppedByUser && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                        <div className="text-xs uppercase tracking-wide text-amber-400">
                          {t('agents.evaluation.details.labels.status')}
                        </div>
                        <div className="mt-1 text-sm font-medium text-amber-300">
                          {t('agents.evaluation.details.stoppedByUser')}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Provider/Model Info */}
                {(entry.provider || entry.model) && (
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3">
                    <div className="text-xs uppercase tracking-wide text-slate-400 mb-2">
                      {t('agents.evaluation.details.labels.providerModel')}
                    </div>
                    <div className="text-sm text-slate-200">
                      {[entry.provider, entry.model].filter(Boolean).join(' / ')}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'request' && (
              <div className="space-y-3">
                {detailsLoading && (
                  <div className="flex items-center justify-center py-8">
                    <p className="text-sm text-slate-400">
                      {t('agents.evaluation.details.loadingSessionData')}
                    </p>
                  </div>
                )}
                {!detailsLoading && detailsError && (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-4">
                    <p className="text-sm text-red-300">{detailsError}</p>
                  </div>
                )}
                {!detailsLoading && lastUserRequest && (
                  <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-4">
                    <div className="text-xs uppercase tracking-wide text-slate-400 mb-2">
                      {t('agents.evaluation.details.lastUserRequest')}
                    </div>
                    <div className="text-sm text-slate-200 whitespace-pre-wrap">
                      {lastUserRequest.content}
                    </div>
                  </div>
                )}
                {!detailsLoading && !detailsError && !lastUserRequest && (
                  <div className="flex items-center justify-center py-8">
                    <p className="text-sm text-slate-400">
                      {entry.sessionId
                        ? t('agents.evaluation.details.noUserMessages')
                        : t('agents.evaluation.details.sessionDataUnavailable')}
                    </p>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'scores' && (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-4">
                  <div className="text-xs uppercase tracking-wide text-slate-400 mb-2">
                    {t('agents.evaluation.details.labels.summary')}
                  </div>
                  <p className="text-sm text-slate-200">{entry.summary}</p>
                </div>

                {entry.subscores && Object.keys(entry.subscores).length > 0 ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {Object.entries(entry.subscores).map(([key, value]) => (
                      <div
                        key={key}
                        className="rounded-lg border border-slate-700/50 bg-slate-900/60 p-3"
                      >
                        <div className="text-xs uppercase tracking-wide text-slate-400">{key}</div>
                        <div className="mt-1 text-lg font-semibold text-sky-100">
                          {typeof value === 'number'
                            ? `${value > 1 ? Math.round(value) : Math.round(value * 100)}%`
                            : String(value)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center justify-center py-8">
                    <p className="text-sm text-slate-400">
                      {t('agents.evaluation.details.noSubscores')}
                    </p>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'errors' && (
              <div className="space-y-3">
                {!entry.sessionId ? (
                  <div className="flex items-center justify-center py-8">
                    <p className="text-sm text-slate-400">
                      {t('agents.evaluation.details.sessionDataUnavailable')}
                    </p>
                  </div>
                ) : detailsError ? (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-4">
                    <p className="text-sm text-red-300">{detailsError}</p>
                  </div>
                ) : !hasErrors ? (
                  <div className="flex items-center justify-center py-8">
                    <p className="text-sm text-slate-400">
                      {t('agents.evaluation.details.noFailedTools')}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {errors!.errors.map((errorRecord, index) => (
                      <div
                        key={`${errorRecord.toolName}-${index}`}
                        className="rounded-lg border border-red-500/30 bg-red-500/10 p-4"
                      >
                        <div className="font-semibold text-red-300">{errorRecord.toolName}</div>
                        <div className="mt-3 space-y-2">
                          <div>
                            <div className="text-xs uppercase tracking-wide text-red-400/80">
                              {t('agents.evaluation.details.labels.input')}
                            </div>
                            <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap rounded border border-red-500/20 bg-red-500/5 p-2 text-xs text-red-200/90">
                              {JSON.stringify(errorRecord.arguments, null, 2)}
                            </pre>
                          </div>
                          <div>
                            <div className="text-xs uppercase tracking-wide text-red-400/80">
                              {t('agents.evaluation.details.labels.output')}
                            </div>
                            <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap rounded border border-red-500/20 bg-red-500/5 p-2 text-xs text-red-200/90">
                              {typeof errorRecord.result === 'string'
                                ? errorRecord.result
                                : JSON.stringify(errorRecord.result, null, 2)}
                            </pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-slate-400">{t('agents.evaluation.details.selectEvaluation')}</p>
      )}
    </Dialog>
  );
}
