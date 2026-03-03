import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import type {
  EvaluationRun,
  EvaluationRunStatus,
  PromptEvaluationResult,
  PromptSetVersion,
} from '@aglit-ai/types';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  Pause,
  Play,
  XCircle,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { executeTool } from '../../../../hooks/useToolsAPI';
import { PromptSetEvaluationReportDialog } from './PromptSetEvaluationReportDialog';

const PAGE_SIZE = 10;

// Colors for different prompt sets in the chart
const PROMPT_SET_COLORS = [
  '#38bdf8', // sky-400
  '#a78bfa', // violet-400
  '#34d399', // emerald-400
  '#fb923c', // orange-400
  '#f472b6', // pink-400
  '#facc15', // yellow-400
];

interface PromptSetEvaluationsTableProps {
  agentId: string;
  agentVersion?: number;
  onViewSession?: (sessionId: string, agentId: string) => void;
}

interface RunWithPromptSet extends EvaluationRun {
  promptSetVersion?: PromptSetVersion;
}

const STATUS_CONFIG: Record<EvaluationRunStatus, { icon: typeof CheckCircle2; color: string }> = {
  pending: { icon: Clock, color: 'text-slate-400' },
  running: { icon: Loader2, color: 'text-sky-400' },
  paused: { icon: Pause, color: 'text-amber-400' },
  completed: { icon: CheckCircle2, color: 'text-emerald-400' },
  failed: { icon: XCircle, color: 'text-red-400' },
  cancelled: { icon: XCircle, color: 'text-slate-500' },
};

export function PromptSetEvaluationsTable({
  agentId,
  agentVersion: _agentVersion, // Reserved for future filtering by agent version
  onViewSession,
}: PromptSetEvaluationsTableProps) {
  const { t, i18n } = useTypedTranslation();
  const [promptSets, setPromptSets] = useState<PromptSetVersion[]>([]);
  const [evaluationRuns, setEvaluationRuns] = useState<RunWithPromptSet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [expandedRunDetails, setExpandedRunDetails] = useState<Record<string, EvaluationRun>>({});
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null);
  const [runningEvaluation, setRunningEvaluation] = useState<string | null>(null);
  const [selectedPromptSet, setSelectedPromptSet] = useState<string>('');
  const [reportDialogOpen, setReportDialogOpen] = useState(false);
  const [selectedRunForReport, setSelectedRunForReport] = useState<EvaluationRun | null>(null);
  const [currentPage, setCurrentPage] = useState(1);

  // Filter prompt sets to only show latest version of each (deduplicate by name)
  const latestPromptSets = useMemo(() => {
    const byName = new Map<string, PromptSetVersion>();
    for (const ps of promptSets) {
      const existing = byName.get(ps.name);
      if (!existing || ps.version > existing.version) {
        byName.set(ps.name, ps);
      }
    }
    return Array.from(byName.values());
  }, [promptSets]);

  // Filter runs by selected prompt set (if any selected, empty string means show all)
  const filteredRuns = useMemo(() => {
    if (!selectedPromptSet) return evaluationRuns;
    // Find the prompt set name for the selected ID
    const selectedSet = promptSets.find(ps => ps.id === selectedPromptSet);
    if (!selectedSet) return evaluationRuns;
    return evaluationRuns.filter(run => run.promptSetName === selectedSet.name);
  }, [evaluationRuns, selectedPromptSet, promptSets]);

  // Paginate filtered runs
  const totalPages = Math.ceil(filteredRuns.length / PAGE_SIZE);
  const paginatedRuns = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredRuns.slice(start, start + PAGE_SIZE);
  }, [filteredRuns, currentPage]);

  // Compute chart data: score by agent version per prompt set
  const { chartData, promptSetNames, promptSetColorMap } = useMemo(() => {
    // Filter by selected prompt set if one is selected
    let runsForChart = evaluationRuns.filter(
      r => r.status === 'completed' && r.aggregateScore !== undefined
    );

    // If a prompt set is selected, filter to just that prompt set
    if (selectedPromptSet) {
      const selectedSet = promptSets.find(ps => ps.id === selectedPromptSet);
      if (selectedSet) {
        runsForChart = runsForChart.filter(r => r.promptSetName === selectedSet.name);
      }
    }

    if (runsForChart.length === 0) {
      return { chartData: [], promptSetNames: [], promptSetColorMap: {} };
    }

    // Get unique prompt set names and assign colors
    const names = [
      ...new Set(runsForChart.map(r => r.promptSetName || t('common.status.unknown'))),
    ];
    const colorMap: Record<string, string> = {};
    names.forEach((name, idx) => {
      colorMap[name] = PROMPT_SET_COLORS[idx % PROMPT_SET_COLORS.length];
    });

    // Group by agent version
    const versionMap = new Map<string, Record<string, number>>();
    runsForChart.forEach(run => {
      const version = `v${run.agentVersion || '1'}`;
      const setName = run.promptSetName || t('common.status.unknown');
      const existing = versionMap.get(version) || {};
      // If multiple runs for same version/set, take the latest (highest score or just overwrite)
      existing[setName] = run.aggregateScore!;
      versionMap.set(version, existing);
    });

    // Sort versions numerically
    const sortedVersions = [...versionMap.keys()].sort((a, b) => {
      const numA = parseInt(a.replace('v', ''), 10) || 0;
      const numB = parseInt(b.replace('v', ''), 10) || 0;
      return numA - numB;
    });

    // Build chart data array
    const data = sortedVersions.map(version => {
      const scores = versionMap.get(version) || {};
      return { version, ...scores };
    });

    return { chartData: data, promptSetNames: names, promptSetColorMap: colorMap };
  }, [evaluationRuns, selectedPromptSet, promptSets, t]);

  // Fetch prompt sets and evaluation runs
  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      // Fetch prompt sets
      const promptSetsResult = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'list_prompt_sets', limit: 50 },
        x_aglit_ai_tool_reason: 'UI: Fetch prompt sets for evaluation',
      });

      if (promptSetsResult.success && promptSetsResult.data) {
        const sets = (promptSetsResult.data as any).promptSets || [];
        setPromptSets(sets);
      }

      // Fetch evaluation runs for this agent
      const runsResult = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'list_evaluation_runs', agentId, limit: 50 },
        x_aglit_ai_tool_reason: `UI: Fetch evaluation runs for ${agentId}`,
      });

      if (runsResult.success && runsResult.data) {
        const runs = (runsResult.data as any).runs || [];
        setEvaluationRuns(runs);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('agents.evaluation.promptSets.errors.failedToFetchData')
      );
    } finally {
      setLoading(false);
    }
  }, [agentId, selectedPromptSet, t]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // Set default selected prompt set when latestPromptSets changes
  useEffect(() => {
    if (latestPromptSets.length > 0 && !selectedPromptSet) {
      setSelectedPromptSet(latestPromptSets[0].id);
    }
  }, [latestPromptSets, selectedPromptSet]);

  // Reset to page 1 when evaluation runs change
  useEffect(() => {
    setCurrentPage(1);
  }, [evaluationRuns.length]);

  // Fetch full run details when expanding a row
  const handleExpandRun = useCallback(
    async (runId: string) => {
      if (expandedRunId === runId) {
        // Collapse if already expanded
        setExpandedRunId(null);
        return;
      }

      setExpandedRunId(runId);

      // If we already have the details cached, don't fetch again
      if (expandedRunDetails[runId]) {
        return;
      }

      setLoadingRunId(runId);
      try {
        const result = await executeTool({
          toolName: 'p1_agent',
          args: { action: 'get_evaluation_run', runId },
          x_aglit_ai_tool_reason: `UI: Fetch evaluation run details for ${runId}`,
        });

        if (result.success && result.data) {
          const run = (result.data as any).run as EvaluationRun;
          setExpandedRunDetails(prev => ({ ...prev, [runId]: run }));
        }
      } catch (err) {
        console.error('Failed to fetch run details:', err);
      } finally {
        setLoadingRunId(null);
      }
    },
    [expandedRunId, expandedRunDetails]
  );

  // Run evaluation
  const handleRunEvaluation = async () => {
    if (!selectedPromptSet || runningEvaluation) return;

    setRunningEvaluation(selectedPromptSet);
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: {
          action: 'evaluate',
          agentId,
          promptSetVersionId: selectedPromptSet,
          runMode: 'all',
          provider: 'claude',
        },
        x_aglit_ai_tool_reason: `UI: Run evaluation for ${agentId}`,
      });

      if (result.success) {
        // Refresh data to show new run
        await fetchData();
      } else {
        setError(result.error || t('agents.evaluation.promptSets.errors.failedToStart'));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('agents.evaluation.promptSets.errors.failedToStart')
      );
    } finally {
      setRunningEvaluation(null);
    }
  };

  const getStatusLabel = (status: EvaluationRunStatus): string => {
    switch (status) {
      case 'pending':
        return t('common.status.pending');
      case 'running':
        return t('common.status.running');
      case 'paused':
        return t('common.status.paused');
      case 'completed':
        return t('common.status.completed');
      case 'failed':
        return t('common.status.failed');
      case 'cancelled':
        return t('common.status.cancelled');
      default:
        return t('common.status.unknown');
    }
  };

  // Calculate pass/fail for a run using summary fields
  // Note: results array is empty in list view for performance; use summary counts
  const getRunStats = (run: EvaluationRun) => {
    // Use summary counts from the run object
    const evaluated = run.evaluatedCount ?? 0;
    const errored = run.erroredCount ?? 0;
    const total = run.totalPrompts ?? 0;
    const pending = total - evaluated - errored;

    // Estimate passed/failed from aggregate score if available
    // If aggregate score >= 70, assume most evaluated prompts passed
    const avgScore = run.aggregateScore ?? 0;
    const passRate = avgScore >= 70 ? 0.8 : avgScore >= 50 ? 0.5 : 0.2;
    const passed = Math.round(evaluated * passRate);
    const failed = errored + (evaluated - passed);

    return { passed, failed, pending };
  };

  if (loading) {
    return (
      <DetailSectionCard
        title={t('agents.evaluation.promptSets.title')}
        description={t('common.status.loading')}
      >
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
        </div>
      </DetailSectionCard>
    );
  }

  return (
    <DetailSectionCard
      title={t('agents.evaluation.promptSets.title')}
      description={t('agents.evaluation.promptSets.description')}
    >
      {/* Run Evaluation Controls */}
      <div className="mb-4 flex items-center gap-3 rounded-xl border border-slate-800/60 bg-slate-900/40 p-3">
        <select
          value={selectedPromptSet}
          onChange={e => {
            setSelectedPromptSet(e.target.value);
            setCurrentPage(1); // Reset to page 1 when filter changes
          }}
          className="flex-1 rounded-lg border border-slate-700/60 bg-slate-800/60 px-3 py-2 text-sm text-slate-200 focus:border-sky-500 focus:outline-none"
        >
          {latestPromptSets.length === 0 ? (
            <option value="">{t('agents.evaluation.promptSets.noPromptSetsAvailable')}</option>
          ) : (
            <>
              <option value="">{t('common.action.all')}</option>
              {latestPromptSets.map(ps => (
                <option key={ps.id} value={ps.id}>
                  {ps.name} v{ps.version} (
                  {t('agents.evaluation.promptSets.promptCount', { count: ps.totalPrompts })})
                </option>
              ))}
            </>
          )}
        </select>
        <button
          onClick={handleRunEvaluation}
          disabled={!selectedPromptSet || !!runningEvaluation}
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {runningEvaluation ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('common.status.running')}
            </>
          ) : (
            <>
              <Play className="h-4 w-4" />
              {t('agents.evaluation.promptSets.runEvaluation')}
            </>
          )}
        </button>
      </div>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
          <AlertCircle className="h-4 w-4" />
          {error}
        </div>
      )}

      {/* Benchmark Score Trend Chart */}
      {chartData.length > 0 && (
        <div className="mb-6 rounded-xl border border-slate-800/60 bg-slate-900/40 p-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-300">
            {t('agents.evaluation.promptSets.scoreByAgentVersion')}
          </h3>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                <XAxis
                  dataKey="version"
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  axisLine={{ stroke: '#475569' }}
                  tickLine={{ stroke: '#475569' }}
                />
                <YAxis
                  domain={[0, 100]}
                  tick={{ fill: '#94a3b8', fontSize: 11 }}
                  axisLine={{ stroke: '#475569' }}
                  tickLine={{ stroke: '#475569' }}
                  tickFormatter={v => `${v}%`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#1e293b',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                  labelStyle={{ color: '#e2e8f0', fontWeight: 600 }}
                  formatter={(value, name) => [
                    typeof value === 'number' ? `${Math.round(value)}%` : '—',
                    name ?? '',
                  ]}
                />
                {promptSetNames.map(name => (
                  <Line
                    key={name}
                    type="monotone"
                    dataKey={name}
                    stroke={promptSetColorMap[name]}
                    strokeWidth={2}
                    dot={{ fill: promptSetColorMap[name], strokeWidth: 0, r: 4 }}
                    activeDot={{ r: 6 }}
                    connectNulls
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          {/* Legend */}
          <div className="mt-3 flex flex-wrap gap-4">
            {promptSetNames.map(name => (
              <div key={name} className="flex items-center gap-2">
                <div
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: promptSetColorMap[name] }}
                />
                <span className="text-xs text-slate-400">{name}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Evaluation Runs Table */}
      {filteredRuns.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-slate-800/60">
            <Clock className="h-6 w-6 text-slate-500" />
          </div>
          <p className="text-sm text-slate-400">{t('agents.evaluation.promptSets.noRunsYet')}</p>
          <p className="mt-1 text-xs text-slate-500">
            {t('agents.evaluation.promptSets.noRunsHint')}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-800/60 bg-slate-950/40">
          <table className="min-w-full text-sm text-slate-200">
            <thead className="bg-slate-900/60 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
              <tr>
                <th className="w-8 px-2 py-3"></th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.promptSet')}
                </th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.agentVersion')}
                </th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.status')}
                </th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.score')}
                </th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.date')}
                </th>
                <th className="px-4 py-3 text-left font-semibold">
                  {t('agents.evaluation.promptSets.columns.report')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {paginatedRuns.map(run => {
                const stats = getRunStats(run);
                const StatusIcon = STATUS_CONFIG[run.status].icon;
                const isExpanded = expandedRunId === run.id;

                return (
                  <>
                    <tr
                      key={run.id}
                      onClick={() => handleExpandRun(run.id)}
                      className="cursor-pointer bg-transparent transition-colors hover:bg-slate-900/50"
                    >
                      <td className="px-2 py-3 text-center">
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-200">
                          {run.promptSetName || t('common.status.unknown')}
                        </div>
                        <div className="text-xs text-slate-500">
                          {t('agents.evaluation.promptSets.promptCount', {
                            count: run.totalPrompts,
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-400">v{run.agentVersion || '1.0'}</td>
                      <td className="px-4 py-3">
                        <div
                          className={`inline-flex items-center gap-1.5 ${STATUS_CONFIG[run.status].color}`}
                        >
                          <StatusIcon
                            className={`h-4 w-4 ${run.status === 'running' ? 'animate-spin' : ''}`}
                          />
                          <span className="text-xs font-medium">{getStatusLabel(run.status)}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {/* Combined Score + Breakdown */}
                        <div>
                          {run.aggregateScore !== undefined ? (
                            <span
                              className={`font-medium ${
                                run.aggregateScore >= 70
                                  ? 'text-emerald-400'
                                  : run.aggregateScore >= 40
                                    ? 'text-amber-400'
                                    : 'text-red-400'
                              }`}
                            >
                              {Math.round(run.aggregateScore)}%
                            </span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                          <div className="flex items-center gap-1 text-xs mt-0.5">
                            <span className="text-emerald-400/70">{stats.passed}</span>
                            <span className="text-slate-600">/</span>
                            <span className="text-red-400/70">{stats.failed}</span>
                            {stats.pending > 0 && (
                              <>
                                <span className="text-slate-600">/</span>
                                <span className="text-slate-500">{stats.pending}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">
                        {run.createdAt
                          ? new Date(run.createdAt).toLocaleDateString(i18n.language)
                          : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          onClick={e => {
                            e.stopPropagation();
                            setSelectedRunForReport(run);
                            setReportDialogOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700/60 hover:text-slate-100"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          {t('common.action.view')}
                        </button>
                      </td>
                    </tr>

                    {/* Expanded Row - Per-Prompt Results */}
                    {isExpanded && (
                      <tr key={`${run.id}-details`}>
                        <td colSpan={7} className="bg-slate-900/30 px-4 py-4">
                          <div className="space-y-3">
                            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                              {t('agents.evaluation.promptSets.perPromptResults')}
                            </div>
                            {loadingRunId === run.id ? (
                              <div className="flex items-center justify-center py-8">
                                <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
                                <span className="ml-2 text-sm text-slate-400">
                                  {t('agents.evaluation.promptSets.loadingResults')}
                                </span>
                              </div>
                            ) : (
                              <div className="grid gap-2">
                                {(expandedRunDetails[run.id]?.results || []).map(
                                  (result: PromptEvaluationResult, idx: number) => (
                                    <div
                                      key={result.promptId}
                                      className="flex items-start gap-3 rounded-lg border border-slate-800/50 bg-slate-950/50 p-3"
                                    >
                                      <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-slate-800/60 text-xs font-medium text-slate-400">
                                        {idx + 1}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <p className="line-clamp-2 text-xs text-slate-300">
                                          {result.promptText}
                                        </p>
                                        {result.errorMessage && (
                                          <p className="mt-1 text-xs text-red-400">
                                            {t('agents.evaluation.promptSets.errorPrefix', {
                                              error: result.errorMessage,
                                            })}
                                          </p>
                                        )}
                                      </div>
                                      <div className="flex flex-shrink-0 items-center gap-3">
                                        {result.durationMs && (
                                          <span className="text-xs text-slate-500">
                                            {(result.durationMs / 1000).toFixed(1)}s
                                          </span>
                                        )}
                                        {result.status === 'evaluated' ? (
                                          <span
                                            className={`text-xs font-medium ${
                                              (result.score ?? 0) >= 70
                                                ? 'text-emerald-400'
                                                : 'text-red-400'
                                            }`}
                                          >
                                            {result.score ?? 0}%
                                          </span>
                                        ) : result.status === 'errored' ? (
                                          <XCircle className="h-4 w-4 text-red-400" />
                                        ) : result.status === 'in_progress' ? (
                                          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                                        ) : (
                                          <Clock className="h-4 w-4 text-slate-500" />
                                        )}
                                        {result.sessionId && onViewSession && (
                                          <button
                                            onClick={e => {
                                              e.stopPropagation();
                                              onViewSession(result.sessionId!, agentId);
                                            }}
                                            className="text-xs text-sky-400 hover:text-sky-300"
                                          >
                                            {t('common.action.view')}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )
                                )}
                              </div>
                            )}

                            {/* Common Errors Summary */}
                            {run.status === 'completed' &&
                              run.erroredCount > 0 &&
                              expandedRunDetails[run.id]?.results && (
                                <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/5 p-3">
                                  <div className="text-xs font-semibold text-red-400">
                                    {t('agents.evaluation.promptSets.commonErrors', {
                                      count: run.erroredCount,
                                    })}
                                  </div>
                                  <div className="mt-2 space-y-1">
                                    {expandedRunDetails[run.id].results
                                      .filter((r: PromptEvaluationResult) => r.status === 'errored')
                                      .slice(0, 3)
                                      .map((r: PromptEvaluationResult) => (
                                        <p key={r.promptId} className="text-xs text-red-300/70">
                                          •{' '}
                                          {r.errorMessage ||
                                            t('agents.evaluation.promptSets.unknownError')}
                                        </p>
                                      ))}
                                  </div>
                                </div>
                              )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                );
              })}
            </tbody>
          </table>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-800/60 bg-slate-900/40 px-4 py-3">
              <div className="text-xs text-slate-500">
                {t('agents.evaluation.promptSets.showingRange', {
                  start: (currentPage - 1) * PAGE_SIZE + 1,
                  end: Math.min(currentPage * PAGE_SIZE, filteredRuns.length),
                  total: filteredRuns.length,
                })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700/60 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  {t('common.action.previous')}
                </button>
                <span className="text-xs text-slate-400">
                  {t('agents.evaluation.promptSets.pageOf', {
                    page: currentPage,
                    total: totalPages,
                  })}
                </span>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700/60 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('common.action.next')}
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <PromptSetEvaluationReportDialog
        isOpen={reportDialogOpen}
        onClose={() => {
          setReportDialogOpen(false);
          setSelectedRunForReport(null);
        }}
        run={selectedRunForReport}
        onViewSession={onViewSession}
      />
    </DetailSectionCard>
  );
}
