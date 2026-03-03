import { useTypedTranslation } from '@/i18n';

import { useCallback, useMemo, useState } from 'react';

import type { EvaluationRun, PromptEvaluationResult } from '@aglit-ai/types';
import {
  BarChart3,
  CheckCircle2,
  Clock,
  FileText,
  Image,
  Lightbulb,
  Loader2,
  Sparkles,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react';

import { executeTool } from '../../../../hooks/useToolsAPI';

interface PromptSetEvaluationReportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  run: EvaluationRun | null;
  onViewSession?: (sessionId: string, agentId: string) => void;
}

interface AIErrorAnalysis {
  summary: string;
  patterns: Array<{
    category: string;
    count: number;
    rootCause: string;
    suggestion: string;
    affectedPrompts: string[];
  }>;
  overallRecommendations: string[];
  estimatedImpact: string;
}

export function PromptSetEvaluationReportDialog({
  isOpen,
  onClose,
  run,
  onViewSession,
}: PromptSetEvaluationReportDialogProps) {
  const { t } = useTypedTranslation();
  const [aiAnalysis, setAiAnalysis] = useState<AIErrorAnalysis | null>(null);
  const [aiAnalysisLoading, setAiAnalysisLoading] = useState(false);
  const [aiAnalysisError, setAiAnalysisError] = useState<string | null>(null);
  const [selectedProofUrl, setSelectedProofUrl] = useState<string | null>(null);

  // Request AI analysis of errors from root agent
  const handleAnalyzeErrors = useCallback(async () => {
    if (!run || run.erroredCount === 0) return;

    setAiAnalysisLoading(true);
    setAiAnalysisError(null);

    try {
      // Prepare error data for analysis
      const errorData = run.results
        .filter(
          (r: PromptEvaluationResult) =>
            r.status === 'errored' || (r.status === 'evaluated' && (r.score ?? 0) < 70)
        )
        .map((r: PromptEvaluationResult) => ({
          promptText: r.promptText,
          errorMessage: r.errorMessage,
          score: r.score,
          status: r.status,
        }));

      const analysisPrompt = `Analyze these evaluation errors and failed prompts from an agent benchmark run. Provide actionable insights.

Evaluation Context:
- Agent: ${run.agentId}
- Prompt Set: ${run.promptSetName}
- Total Prompts: ${run.totalPrompts}
- Passed: ${run.evaluatedCount - run.results.filter(r => r.status === 'evaluated' && (r.score ?? 0) < 70).length}
- Failed/Errored: ${errorData.length}

Failed/Errored Prompts:
${JSON.stringify(errorData, null, 2)}

Please analyze and respond with JSON in this exact format:
{
  "summary": "Brief 1-2 sentence summary of the main issues",
  "patterns": [
    {
      "category": "Category name (e.g., 'Timeout Issues', 'Tool Failures', 'Low Scores')",
      "count": <number of affected prompts>,
      "rootCause": "Likely root cause of this pattern",
      "suggestion": "Specific actionable suggestion to fix this",
      "affectedPrompts": ["First few words of affected prompts..."]
    }
  ],
  "overallRecommendations": ["Top 3 recommendations to improve agent performance"],
  "estimatedImpact": "If recommendations are followed, expected improvement (e.g., 'Could improve pass rate by 20-30%')"
}`;

      const result = await executeTool({
        toolName: 'p1_chat',
        args: {
          action: 'send_message',
          agent_id: 'root-agent',
          message: analysisPrompt,
          waitForCompletion: true,
          timeout: 60000,
        },
        x_aglit_ai_tool_reason: 'UI: Analyze evaluation errors with AI',
      });

      if (result.success && result.data) {
        // Extract JSON from response
        const responseText = (result.data as any).response || (result.data as any).message || '';
        const jsonMatch = responseText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const analysis = JSON.parse(jsonMatch[0]) as AIErrorAnalysis;
          setAiAnalysis(analysis);
        } else {
          throw new Error(t('agents.evaluation.parseAnalysisFailed'));
        }
      } else {
        throw new Error(result.error || t('agents.evaluation.getAnalysisFailed'));
      }
    } catch (err) {
      setAiAnalysisError(
        err instanceof Error ? err.message : t('agents.evaluation.analyzeErrorsFailed')
      );
    } finally {
      setAiAnalysisLoading(false);
    }
  }, [run, t]);

  // Calculate statistics
  const stats = useMemo(() => {
    if (!run) return null;

    const passed = run.results.filter(
      (r: PromptEvaluationResult) => r.status === 'evaluated' && (r.score ?? 0) >= 70
    );
    const failed = run.results.filter(
      (r: PromptEvaluationResult) =>
        r.status === 'errored' || (r.status === 'evaluated' && (r.score ?? 0) < 70)
    );
    const pending = run.results.filter(
      (r: PromptEvaluationResult) => r.status === 'not_evaluated' || r.status === 'in_progress'
    );

    const scores = run.results
      .filter((r: PromptEvaluationResult) => r.status === 'evaluated' && r.score !== undefined)
      .map((r: PromptEvaluationResult) => r.score as number);

    const avgScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    const minScore = scores.length > 0 ? Math.min(...scores) : null;
    const maxScore = scores.length > 0 ? Math.max(...scores) : null;

    // Calculate score distribution
    const distribution = {
      excellent: scores.filter(s => s >= 90).length,
      good: scores.filter(s => s >= 70 && s < 90).length,
      fair: scores.filter(s => s >= 50 && s < 70).length,
      poor: scores.filter(s => s < 50).length,
    };

    // Calculate average duration
    const durations = run.results
      .filter((r: PromptEvaluationResult) => r.durationMs !== undefined)
      .map((r: PromptEvaluationResult) => r.durationMs as number);
    const avgDuration =
      durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : null;

    return {
      passed: passed.length,
      failed: failed.length,
      pending: pending.length,
      total: run.results.length,
      avgScore,
      minScore,
      maxScore,
      distribution,
      avgDuration,
      passRate: run.results.length > 0 ? (passed.length / run.results.length) * 100 : 0,
    };
  }, [run]);

  if (!isOpen || !run) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="relative max-h-[85vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-700/60 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800/60 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {t('agents.evaluation.report.title')}
            </h2>
            <p className="text-sm text-slate-400">
              {run.promptSetName} • v{run.agentVersion || '1.0'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="max-h-[calc(85vh-80px)] overflow-y-auto p-6">
          {stats && (
            <div className="space-y-6">
              {/* Summary Cards */}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                    <span className="text-2xl font-bold text-emerald-400">{stats.passed}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {t('agents.evaluation.report.summary.passed')}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                    <XCircle className="h-5 w-5 text-red-400" />
                    <span className="text-2xl font-bold text-red-400">{stats.failed}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {t('agents.evaluation.report.summary.failed')}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                    <BarChart3 className="h-5 w-5 text-sky-400" />
                    <span className="text-2xl font-bold text-sky-400">
                      {stats.avgScore !== null ? `${Math.round(stats.avgScore)}%` : '—'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {t('agents.evaluation.report.summary.averageScore')}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                    <Clock className="h-5 w-5 text-amber-400" />
                    <span className="text-2xl font-bold text-amber-400">
                      {stats.avgDuration !== null
                        ? stats.avgDuration >= 60000
                          ? `${(stats.avgDuration / 60000).toFixed(1)}m`
                          : `${(stats.avgDuration / 1000).toFixed(1)}s`
                        : '—'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {t('agents.evaluation.report.summary.averageDuration')}
                  </p>
                </div>
              </div>

              {/* Score Distribution */}
              <div className="rounded-xl border border-slate-800/60 bg-slate-950/40 p-4">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-300">
                  <BarChart3 className="h-4 w-4" />
                  {t('agents.evaluation.report.scoreDistribution')}
                </h3>
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-slate-400">90-100%</span>
                    <div className="flex-1 h-4 rounded-full bg-slate-800/60 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all"
                        style={{
                          width: `${stats.total > 0 ? (stats.distribution.excellent / stats.total) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <span className="w-8 text-right text-xs text-slate-400">
                      {stats.distribution.excellent}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-slate-400">70-89%</span>
                    <div className="flex-1 h-4 rounded-full bg-slate-800/60 overflow-hidden">
                      <div
                        className="h-full bg-sky-500 transition-all"
                        style={{
                          width: `${stats.total > 0 ? (stats.distribution.good / stats.total) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <span className="w-8 text-right text-xs text-slate-400">
                      {stats.distribution.good}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-slate-400">50-69%</span>
                    <div className="flex-1 h-4 rounded-full bg-slate-800/60 overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all"
                        style={{
                          width: `${stats.total > 0 ? (stats.distribution.fair / stats.total) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <span className="w-8 text-right text-xs text-slate-400">
                      {stats.distribution.fair}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="w-20 text-xs text-slate-400">&lt;50%</span>
                    <div className="flex-1 h-4 rounded-full bg-slate-800/60 overflow-hidden">
                      <div
                        className="h-full bg-red-500 transition-all"
                        style={{
                          width: `${stats.total > 0 ? (stats.distribution.poor / stats.total) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <span className="w-8 text-right text-xs text-slate-400">
                      {stats.distribution.poor}
                    </span>
                  </div>
                </div>
              </div>

              {/* AI-Powered Error Analysis */}
              {(run.erroredCount > 0 || stats.failed > 0) && (
                <div className="rounded-xl border border-purple-500/20 bg-purple-500/5 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-purple-400">
                      <Sparkles className="h-4 w-4" />
                      {t('agents.evaluation.report.aiAnalysis.title')}
                    </h3>
                    {!aiAnalysis && (
                      <button
                        onClick={handleAnalyzeErrors}
                        disabled={aiAnalysisLoading}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600/80 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-purple-500 disabled:opacity-50"
                      >
                        {aiAnalysisLoading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {t('agents.evaluation.report.aiAnalysis.analyzing')}
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            {t('agents.evaluation.report.aiAnalysis.analyzeAction')}
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {aiAnalysisError && (
                    <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/10 p-2 text-xs text-red-400">
                      {aiAnalysisError}
                    </div>
                  )}

                  {aiAnalysis ? (
                    <div className="space-y-4">
                      {/* Summary */}
                      <div className="rounded-lg bg-slate-950/40 p-3">
                        <p className="text-sm text-purple-200">{aiAnalysis.summary}</p>
                      </div>

                      {/* Error Patterns */}
                      {aiAnalysis.patterns.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-medium text-slate-400">
                            {t('agents.evaluation.report.aiAnalysis.errorPatterns')}
                          </p>
                          {aiAnalysis.patterns.map((pattern, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-slate-800/50 bg-slate-950/40 p-3"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-sm font-medium text-red-300">
                                    {pattern.category}
                                  </p>
                                  <p className="mt-1 text-xs text-slate-500">
                                    {t('agents.evaluation.report.aiAnalysis.promptsAffected', {
                                      count: pattern.count,
                                    })}
                                  </p>
                                </div>
                              </div>
                              <p className="mt-2 text-xs text-slate-400">
                                <span className="font-medium text-slate-300">
                                  {t('agents.evaluation.report.aiAnalysis.rootCauseLabel')}
                                </span>{' '}
                                {pattern.rootCause}
                              </p>
                              <div className="mt-2 flex items-start gap-2 rounded-lg bg-emerald-500/10 p-2">
                                <Lightbulb className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400" />
                                <p className="text-xs text-emerald-200">{pattern.suggestion}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Overall Recommendations */}
                      {aiAnalysis.overallRecommendations.length > 0 && (
                        <div className="rounded-lg border border-sky-500/20 bg-sky-500/5 p-3">
                          <p className="mb-2 text-xs font-medium text-sky-400">
                            {t('agents.evaluation.report.aiAnalysis.recommendations')}
                          </p>
                          <ul className="space-y-1.5">
                            {aiAnalysis.overallRecommendations.map((rec, idx) => (
                              <li key={idx} className="flex items-start gap-2 text-xs text-sky-200">
                                <span className="mt-1.5 h-1 w-1 flex-shrink-0 rounded-full bg-sky-400" />
                                {rec}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Impact Estimate */}
                      {aiAnalysis.estimatedImpact && (
                        <div className="rounded-lg bg-emerald-500/10 p-2 text-center">
                          <p className="text-xs text-emerald-300">{aiAnalysis.estimatedImpact}</p>
                        </div>
                      )}
                    </div>
                  ) : (
                    !aiAnalysisLoading && (
                      <p className="text-xs text-slate-500">
                        {t('agents.evaluation.report.aiAnalysis.emptyHint')}
                      </p>
                    )
                  )}
                </div>
              )}

              {/* Per-Prompt Results */}
              <div className="rounded-xl border border-slate-800/60 bg-slate-950/40 p-4">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-300">
                  <FileText className="h-4 w-4" />
                  {t('agents.evaluation.report.perPromptResults', { count: run.results.length })}
                </h3>
                <div className="max-h-80 space-y-2 overflow-y-auto">
                  {run.results.map((result: PromptEvaluationResult, idx: number) => (
                    <div
                      key={result.promptId}
                      className="rounded-lg border border-slate-800/50 bg-slate-900/50 p-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-slate-800/60 text-xs font-medium text-slate-400">
                          {idx + 1}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-xs text-slate-300">{result.promptText}</p>
                          {result.errorMessage && (
                            <p className="mt-1 text-xs text-red-400">
                              {t('agents.evaluation.report.errorPrefix', {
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
                                (result.score ?? 0) >= 70 ? 'text-emerald-400' : 'text-red-400'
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
                              onClick={() => onViewSession(result.sessionId!, run.agentId)}
                              className="text-xs text-sky-400 hover:text-sky-300"
                            >
                              {t('common.action.view')}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Proof Image */}
                      {result.proofAssetUrl && (
                        <div className="mt-3 pl-9">
                          <div className="flex items-center gap-2 mb-1.5">
                            <Image className="h-3.5 w-3.5 text-emerald-400" />
                            <span className="text-xs font-medium text-emerald-400">
                              {t('agents.evaluation.report.proofOfCompletion')}
                            </span>
                          </div>
                          <button
                            onClick={() => setSelectedProofUrl(result.proofAssetUrl!)}
                            className="group relative overflow-hidden rounded-lg border border-slate-700/50 hover:border-slate-600"
                          >
                            <img
                              src={result.proofAssetUrl}
                              alt={t('agents.evaluation.report.proofImageAlt')}
                              className="h-24 w-auto max-w-full object-cover"
                            />
                            <div className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition group-hover:opacity-100">
                              <ZoomIn className="h-5 w-5 text-white" />
                            </div>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Metadata */}
              <div className="flex flex-wrap gap-4 text-xs text-slate-500">
                <span>{t('agents.evaluation.report.runId', { id: run.id })}</span>
                <span>
                  {t('agents.evaluation.report.createdAt', {
                    date: run.createdAt ? new Date(run.createdAt).toLocaleString() : '—',
                  })}
                </span>
                {run.completedAt && (
                  <span>
                    {t('agents.evaluation.report.completedAt', {
                      date: new Date(run.completedAt).toLocaleString(),
                    })}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Image Lightbox */}
      {selectedProofUrl && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={() => setSelectedProofUrl(null)}
        >
          <div className="relative max-h-[90vh] max-w-[90vw]">
            <button
              onClick={() => setSelectedProofUrl(null)}
              className="absolute -right-3 -top-3 rounded-full bg-slate-800 p-2 text-slate-300 shadow-lg hover:bg-slate-700 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={selectedProofUrl}
              alt={t('agents.evaluation.report.proofImageAlt')}
              className="max-h-[85vh] max-w-[85vw] rounded-lg object-contain shadow-2xl"
              onClick={e => e.stopPropagation()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
