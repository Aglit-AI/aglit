import type { SessionMessage } from '@aglit-ai/types';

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
  activeTab: 'request' | 'scores' | 'tools';
  onTabChange: (tab: 'request' | 'scores' | 'tools') => void;
  onClose: () => void;
}

const DETAIL_TABS: Array<{ id: string; name: string }> = [
  { id: 'request', name: 'Last Request' },
  { id: 'scores', name: 'Scores' },
  { id: 'tools', name: 'Failed Tools' },
] ;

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
}: EvaluationDetailsDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="7xl"
      title={entry ? entry.summary : 'Evaluation Details'}
    >
      {entry ? (
        <div className="space-y-6">
          <div className="space-y-4">
            <div className="rounded-lg border border-blue-400/20 bg-slate-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs uppercase tracking-wide text-blue-200/80">
                    Evaluation Summary
                  </div>
                  <div className="mt-1 text-base font-semibold text-white">
                    {entry.chatTitle || entry.summary}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs text-blue-100/70">
                  <span className="rounded-full bg-blue-500/20 px-3 py-1 font-medium text-blue-100/90">
                    Score:{' '}
                    {typeof entry.score === 'number'
                      ? `${Math.round(entry.score * 100)}%`
                      : 'Pending'}
                  </span>
                  <span className="rounded-full border border-blue-500/30 px-3 py-1 font-medium text-blue-100/80">
                    {entry.toolsUsed.length} tools
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 space-y-3">
              <div className="text-xs uppercase tracking-wide text-blue-200/80">
                Feedback Summary
              </div>
              <p className="text-sm leading-relaxed text-blue-100/90">
                {entry.feedback || 'No feedback provided for this evaluation.'}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <div className="text-xs uppercase tracking-wide text-blue-200/80">
                  Overall Score
                </div>
                <div className="mt-1 text-2xl font-semibold text-white">
                  {typeof entry.score === 'number'
                    ? `${Math.round(entry.score * 100)}%`
                    : 'N/A'}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase tracking-wide text-blue-200/80">Completed</div>
                <div className="mt-1 text-sm text-blue-100/90">
                  {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : 'Unknown'}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase tracking-wide text-blue-200/80">
                  Agent Version
                </div>
                <div className="mt-1 text-sm text-blue-100/90">
                  {entry.agentVersion || defaultAgentVersion || 'v1.0'}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-blue-400/30 bg-white/5">
              <FlexibleTabs
                tabs={DETAIL_TABS}
                activeTab={activeTab}
                onTabChange={tabId => onTabChange(tabId as typeof activeTab)}
                variant="pills"
                tone="glass"
                className="border-b border-white/10"
              />
              <div className="p-6">
                {activeTab === 'request' && (
                  <div className="space-y-3">
                    <div className="text-xs uppercase tracking-wide text-blue-200/80">
                      User's Last Request
                    </div>
                    {detailsLoading && (
                      <p className="text-sm text-blue-100/80">Loading session data…</p>
                    )}
                    {!detailsLoading && detailsError && (
                      <p className="text-sm text-red-200/80">{detailsError}</p>
                    )}
                    {!detailsLoading && lastUserRequest && (
                      <div className="rounded-md border border-blue-400/20 bg-slate-950/60 p-4 text-sm text-blue-100/90 whitespace-pre-wrap">
                        {lastUserRequest.content}
                      </div>
                    )}
                    {!detailsLoading && !lastUserRequest && (
                      <p className="text-sm text-blue-100/70">
                        {entry.sessionId
                          ? 'No user messages were found in this session.'
                          : 'Session data is not available for this evaluation.'}
                      </p>
                    )}
                  </div>
                )}

                {activeTab === 'scores' && (
                  <div className="space-y-4">
                    <div>
                      <div className="text-xs uppercase tracking-wide text-blue-200/80">
                        Score Breakdown
                      </div>
                      <p className="mt-2 text-sm text-blue-100/80">{entry.summary}</p>
                      {typeof entry.score !== 'number' && (
                        <p className="mt-2 text-xs text-blue-100/60">
                          No quantitative score was recorded for this evaluation.
                        </p>
                      )}
                    </div>
                    {entry.subscores && Object.keys(entry.subscores).length > 0 ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {Object.entries(entry.subscores).map(([key, value]) => (
                          <div
                            key={key}
                            className="rounded-md border border-blue-400/20 bg-slate-950/60 p-3 text-sm text-blue-100/90"
                          >
                            <div className="text-xs uppercase tracking-wide text-blue-200/70">
                              {key}
                            </div>
                            <div className="mt-1 text-lg font-semibold text-white">
                              {typeof value === 'number'
                                ? `${value > 1 ? Math.round(value) : Math.round(value * 100)}%`
                                : String(value)}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-blue-100/70">No subscore data available.</p>
                    )}
                  </div>
                )}

                {activeTab === 'tools' && (
                  <div className="space-y-3">
                    <div className="text-xs uppercase tracking-wide text-blue-200/80">
                      Failed Tool Executions
                    </div>
                    {entry.sessionId ? (
                      (() => {
                        const errors = entry ? sessionErrors[entry.id] : undefined;
                        if (detailsError) {
                          return <p className="text-sm text-red-200/80">{detailsError}</p>;
                        }
                        if (!errors || errors.errorCount === 0) {
                          return (
                            <p className="text-sm text-blue-100/70">
                              No failed tools were recorded for this session.
                            </p>
                          );
                        }
                        return (
                          <div className="space-y-3">
                            {errors.errors.map((errorRecord, index) => (
                              <div
                                key={`${errorRecord.toolName}-${index}`}
                                className="rounded-md border border-red-400/30 bg-red-500/10 p-4 text-sm text-red-100/90"
                              >
                                <div className="font-semibold text-red-100">
                                  {errorRecord.toolName}
                                </div>
                                <div className="mt-2">
                                  <div className="text-xs uppercase tracking-wide text-red-200/70">
                                    Input
                                  </div>
                                  <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-red-400/20 bg-red-500/10 p-2 text-xs text-red-100/90">
                                    {JSON.stringify(errorRecord.arguments, null, 2)}
                                  </pre>
                                </div>
                                <div className="mt-3">
                                  <div className="text-xs uppercase tracking-wide text-red-200/70">
                                    Output
                                  </div>
                                  <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-red-400/20 bg-red-500/10 p-2 text-xs text-red-100/90">
                                    {typeof errorRecord.result === 'string'
                                      ? errorRecord.result
                                      : JSON.stringify(errorRecord.result, null, 2)}
                                  </pre>
                                </div>
                              </div>
                            ))}
                          </div>
                        );
                      })()
                    ) : (
                      <p className="text-sm text-blue-100/70">
                        Session data is not available for this evaluation.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-sm text-blue-100/80">Select an evaluation to view its details.</p>
      )}
    </Dialog>
  );
}
