import { useEffect, useMemo, useState } from 'react';

import { BarChart3, ChevronLeft, ChevronRight, Eye, AlertCircle } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { Agent } from '../../../../stores/agentStore';
import { SessionConversation } from '@aglit-ai/types';
import { SessionViewerDialog } from '../../../../components/SessionViewerDialog';

interface AgentEvaluationProps {
  agent: Agent;
  versionHistory?: {
    agentId: string;
    versions: Array<{ version: string; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: string;
  } | null;
}

export function AgentEvaluation({ agent, versionHistory }: AgentEvaluationProps) {

  // Evaluation pagination state
  const [evaluationPage, setEvaluationPage] = useState(1);
  const [evaluationPageSize] = useState(3);

  const [evaluationData, setEvaluationData] = useState<{
    evaluations: Array<{
      id: string;
      targetType: string;
      targetId: string;
      evaluation: string;
      createdAt: string;
      addressed: boolean;
      addressedAt?: string;
      metadata?: any;
    }>;
    summary: {
      total: number;
      unaddressed: number;
      addressed: number;
    };
  } | null>(null);

  // Session errors state - maps evaluation ID to session error data
  const [sessionErrors, setSessionErrors] = useState<Record<string, {
    errorCount: number;
    errors: Array<{
      toolName: string;
      timestamp: Date;
      arguments: Record<string, any>;
      result: any;
    }>;
  }>>({});

  // Session viewer state
  const [viewerOpen, setViewerOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SessionConversation | null>(null);

  // Fetch evaluations from API
  useEffect(() => {
    if (!agent?.id) return;

    const fetchEvaluations = async () => {
      try {
        console.log('[AgentEvaluation] Fetching evaluations for agent:', agent.id);
        const response = await fetch(`http://localhost:49117/agents/${agent.id}/evaluations?includeAddressed=true`);
        console.log('[AgentEvaluation] Response status:', response.status);
        if (response.ok) {
          const data = await response.json();
          console.log('[AgentEvaluation] Received evaluation data:', data);
          setEvaluationData(data);

          // Fetch session errors for each evaluation that has a sessionId
          const errorsMap: Record<string, any> = {};
          for (const evaluation of data.evaluations) {
            if (evaluation.metadata?.sessionId && evaluation.metadata?.agentId) {
              try {
                const errorResponse = await fetch(
                  `http://localhost:49117/session-history/session/${evaluation.metadata.sessionId}/errors?agentId=${evaluation.metadata.agentId}`
                );
                if (errorResponse.ok) {
                  const errorData = await errorResponse.json();
                  errorsMap[evaluation.id] = errorData;
                }
              } catch (error) {
                console.warn(`[AgentEvaluation] Failed to fetch errors for session ${evaluation.metadata.sessionId}:`, error);
              }
            }
          }
          setSessionErrors(errorsMap);
        }
      } catch (error) {
        console.error('[AgentEvaluation] Failed to fetch evaluations:', error);
      }
    };

    fetchEvaluations();
  }, [agent?.id]);

  const evaluationEntries = useMemo(() => {
    console.log('[AgentEvaluation] Building evaluation entries. Agent ID:', agent?.id, 'Evaluation data:', evaluationData);

    if (!agent?.id || !evaluationData?.evaluations) {
      console.log('[AgentEvaluation] No data available - returning empty array');
      return [] as Array<{
        id: string;
        summary: string;
        score: number;
        rawScore: number;
        feedback: string;
        toolsUsed: string[];
        completedAt?: string;
        chatTitle?: string;
        agentVersion?: string;
        subscores?: Record<string, any>;
        sessionId?: string;
        agentId?: string;
      }>;
    }

    const entries: Array<{
      id: string;
      summary: string;
      score: number;
      rawScore: number;
      feedback: string;
      toolsUsed: string[];
      completedAt?: string;
      chatTitle?: string;
      agentVersion?: string;
      subscores?: Record<string, any>;
      sessionId?: string;
      agentId?: string;
    }> = [];

    // Transform evaluation data into evaluation entries
    evaluationData.evaluations.forEach((item) => {
      // Extract overallScore from metadata, default to 0.75 if not present
      const overallScore = item.metadata?.overallScore ?? 0.75;
      // Normalize to 0-1 range if needed
      const normalizedScore = overallScore > 1 ? overallScore / 100 : overallScore;

      entries.push({
        id: item.id,
        summary: item.metadata?.summary || item.evaluation || 'Evaluation',
        score: normalizedScore,
        rawScore: Math.round(normalizedScore * 100),
        feedback: item.evaluation,
        toolsUsed: item.metadata?.toolsUsed || [],
        completedAt: item.createdAt,
        chatTitle: item.metadata?.chatTitle,
        agentVersion: item.metadata?.version,
        subscores: item.metadata?.subscores,
        sessionId: item.metadata?.sessionId,
        agentId: item.metadata?.agentId
      });
    });

    console.log('[AgentEvaluation] Built', entries.length, 'evaluation entries');

    // TODO: Repalce with new data structures
    // chats
    //   .filter(chat => {
    //     // Check if chat has agentId field, or if any message points to this agent
    //     return chat.agentId === agent.id || chat.messages?.some(msg => msg?.to?.id === agent.id);
    //   })
    //   .forEach(chat => {
    //     chat.messages?.forEach((message: any, index: number) => {
    //       if (!message || message.type !== 'tool' || !message.isHiddenFromUser) return;
    //       if (!message.content || typeof message.content !== 'string') return;

    //       try {
    //         const parsed = JSON.parse(message.content);
    //         if (parsed?.toolName !== 'conversation_complete') return;

    //         const structured = parsed?.result?.structuredContent;
    //         if (!structured || typeof structured !== 'object') return;

    //         const normalizedFromPayload = Number(structured.normalizedScore);
    //         const rawScore = Number(
    //           structured.confidenceScore ?? structured.score ?? normalizedFromPayload ?? 0
    //         );
    //         let normalizedScore = Number.isFinite(rawScore) ? rawScore : 0;
    //         if (normalizedScore > 1) normalizedScore = normalizedScore / 100;
    //         if (normalizedScore < 0) normalizedScore = 0;
    //         if (normalizedScore > 1) normalizedScore = 1;
    //         if (Number.isFinite(normalizedFromPayload)) {
    //           normalizedScore = Math.max(0, Math.min(1, normalizedFromPayload));
    //         }

    //         const toolsUsed = Array.isArray(structured.toolsUsed)
    //           ? structured.toolsUsed.filter((t: unknown) => typeof t === 'string')
    //           : [];

    //         entries.push({
    //           id: `${chat.id}-${message.id ?? index}`,
    //           summary:
    //             typeof structured.summary === 'string' && structured.summary.trim().length > 0
    //               ? structured.summary
    //               : chat.title || `Task ${entries.length + 1}`,
    //           score: normalizedScore,
    //           rawScore: Number.isFinite(rawScore) ? rawScore : 0,
    //           feedback: typeof structured.feedback === 'string' ? structured.feedback : '',
    //           toolsUsed,
    //           completedAt:
    //             structured.completedAt || message.timestamp || message.createdAt || chat.updatedAt,
    //           chatTitle: chat.title,
    //           agentVersion:
    //             typeof structured.agentVersion === 'string' ? structured.agentVersion : undefined,
    //         });
    //       } catch (error) {
    //         console.warn('Failed to parse evaluation entry from tool message:', error);
    //       }
    //     });
    //   });

    entries.sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateB - dateA;
    });

    console.log(
      `AgentEvaluation: Found ${entries.length} evaluation entries for agent ${agent.id}`
    );
    if (entries.length > 0) {
      console.log('First entry:', entries[0]);
    }

    return entries;
  }, [agent?.id, evaluationData]);

  // Handle viewing session
  const handleViewSession = async (sessionId: string, agentId: string) => {
    try {
      const response = await fetch(`http://localhost:49117/session-history/session/${sessionId}?agentId=${agentId}`);
      if (response.ok) {
        const data = await response.json();
        setSelectedSession(data.conversation);
        setViewerOpen(true);
      }
    } catch (error) {
      console.error('[AgentEvaluation] Failed to fetch session:', error);
    }
  };

  const scoreTrend = useMemo(() => {
    return [...evaluationEntries].sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateB - dateA; // Sort by most recent first
    });
  }, [evaluationEntries]);

  // Paginated evaluation data
  const paginatedEvaluations = useMemo(() => {
    const startIndex = (evaluationPage - 1) * evaluationPageSize;
    const endIndex = startIndex + evaluationPageSize;
    return scoreTrend.slice(startIndex, endIndex);
  }, [scoreTrend, evaluationPage, evaluationPageSize]);

  const totalPages = Math.ceil(scoreTrend.length / evaluationPageSize);

  // Calculate weighted average trend data for line chart (aggregated by day)
  const trendData = useMemo(() => {
    if (scoreTrend.length === 0) return [];

    // Sort by completion time to create chronological trend
    const chronological = [...scoreTrend].sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateA - dateB;
    });

    // Group entries by day
    const groupedByDay = new Map<string, typeof chronological>();

    chronological.forEach(entry => {
      const date = entry.completedAt ? new Date(entry.completedAt) : new Date();
      const dayKey = date.toISOString().split('T')[0]; // YYYY-MM-DD format

      if (!groupedByDay.has(dayKey)) {
        groupedByDay.set(dayKey, []);
      }
      groupedByDay.get(dayKey)!.push(entry);
    });

    // Convert grouped data to daily aggregated scores
    const dailyEntries = Array.from(groupedByDay.entries()).map(([dayKey, entries]) => {
      // Calculate weighted average for the day (more recent entries in the day have higher weight)
      let weightedSum = 0;
      let totalWeight = 0;

      entries.forEach((entry, idx) => {
        const weight = idx + 1; // Linear weighting within the day
        weightedSum += entry.score * weight;
        totalWeight += weight;
      });

      const weightedAverage = weightedSum / totalWeight;
      const date = new Date(dayKey);

      return {
        date: dayKey,
        weightedAverage,
        count: entries.length,
        entries,
        dateObj: date,
        // Use the most recent entry's metadata for display
        latestEntry: entries[entries.length - 1],
      };
    });

    // Sort daily entries chronologically
    dailyEntries.sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

    const windowSize = 3; // Moving average window for daily data
    const trends = [];

    for (let i = 0; i < dailyEntries.length; i++) {
      const start = Math.max(0, i - windowSize + 1);
      const window = dailyEntries.slice(start, i + 1);

      // Calculate weighted average across recent days
      let weightedSum = 0;
      let totalWeight = 0;

      window.forEach((dayEntry, idx) => {
        const weight = idx + 1; // More recent days have higher weight
        weightedSum += dayEntry.weightedAverage * weight;
        totalWeight += weight;
      });

      const weightedAverage = weightedSum / totalWeight;
      const currentDay = dailyEntries[i];

      const dateStr = currentDay.dateObj.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });

      trends.push({
        x: i,
        y: Math.round(weightedAverage * 100), // Convert to percentage for Recharts
        score: Math.round(weightedAverage * 100),
        date: currentDay.date,
        dateLabel: dateStr,
        actualScore: Math.round(currentDay.weightedAverage * 100),
        summary: `${currentDay.count} evaluation${currentDay.count > 1 ? 's' : ''} completed`,
        agentVersion: currentDay.latestEntry.agentVersion || 'Unknown',
        reportNumber: i + 1,
        evaluationsCount: currentDay.count,
      });
    }

    return trends;
  }, [scoreTrend]);

  // Color mapping for different versions
  const versionColors = useMemo(() => {
    const colors = [
      'rgb(34, 197, 94)', // Green (default)
      'rgb(59, 130, 246)', // Blue
      'rgb(168, 85, 247)', // Purple
      'rgb(245, 158, 11)', // Amber
      'rgb(239, 68, 68)', // Red
      'rgb(20, 184, 166)', // Teal
      'rgb(251, 146, 60)', // Orange
      'rgb(236, 72, 153)', // Pink
    ];

    const versions = [
      ...new Set(trendData.map(point => point.agentVersion).filter(Boolean)),
    ].sort();
    const colorMap: Record<string, string> = {};

    versions.forEach((version, index) => {
      colorMap[version] = colors[index % colors.length];
    });

    return colorMap;
  }, [trendData]);

  // Get unique versions for creating separate lines
  const uniqueVersions = useMemo(() => {
    return [...new Set(trendData.map(point => point.agentVersion))].sort();
  }, [trendData]);

  // Prepare data for Recharts with version-specific data points
  const chartData = useMemo(() => {
    if (trendData.length === 0) return [];

    // Create a unified data structure where each point has all possible version values
    const result = trendData.map((point, idx) => {
      const base: Record<string, any> = {
        name: point.dateLabel,
        reportNumber: point.reportNumber,
        fullDate: point.date ? new Date(point.date).toLocaleDateString() : 'Unknown',
        summary: point.summary,
        x: idx,
      };

      // Add version-specific score fields
      uniqueVersions.forEach(version => {
        if (point.agentVersion === version) {
          base[`score_${version.replace(/\./g, '_')}`] = point.score;
          base[`actualScore_${version.replace(/\./g, '_')}`] = point.actualScore;
        }
      });

      return base;
    });

    return result;
  }, [trendData, uniqueVersions]);

  if (evaluationEntries.length === 0) {
    return (
      <div className="p-8 space-y-6 h-full overflow-y-auto">
        <div className="text-center py-12">
          <BarChart3 className="mx-auto h-16 w-16 text-neutral-400 dark:text-neutral-500 mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Evaluations Yet
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 max-w-md mx-auto">
            When this agent completes conversations with a confidence score, you&apos;ll see the
            results charted here along with qualitative feedback.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-8 space-y-6 h-full overflow-y-auto">
      <div className="border border-neutral-200 dark:border-neutral-700 rounded-xl bg-white dark:bg-neutral-900/40 p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              Weighted Average Score
            </h3>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              An weighted score between 1-100 for {agent.name} as ranked by an LLM.
            </p>
          </div>
        </div>
        <div className="h-32 relative">
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chartData}
                margin={{
                  top: 5,
                  right: 10,
                  left: 15,
                  bottom: 5,
                }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="currentColor"
                  className="text-neutral-200 dark:text-neutral-700"
                  opacity={0.3}
                />
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 10, fill: 'currentColor' }}
                  className="text-neutral-400 dark:text-neutral-500"
                  interval="preserveStartEnd"
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 10, fill: 'currentColor' }}
                  className="text-neutral-500 dark:text-neutral-400"
                  domain={[0, 100]}
                  type="number"
                  ticks={[0, 25, 50, 75, 100]}
                  interval={0}
                  allowDecimals={false}
                  tickFormatter={value => `${value}%`}
                  width={30}
                />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      // Find which version has data for this point
                      const activeVersion = uniqueVersions.find(
                        version => data[`score_${version.replace(/\./g, '_')}`] !== undefined
                      );

                      if (!activeVersion) return null;

                      const score = data[`score_${activeVersion.replace(/\./g, '_')}`];
                      const actualScore = data[`actualScore_${activeVersion.replace(/\./g, '_')}`];

                      return (
                        <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-lg p-3 shadow-lg">
                          <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                            Day #{data.reportNumber}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {data.fullDate}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            Version: {activeVersion}
                          </p>
                          <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                            Score: {score}% (Daily Avg: {actualScore}%)
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                            {data.evaluationsCount
                              ? `${data.evaluationsCount} evaluation${data.evaluationsCount > 1 ? 's' : ''}`
                              : data.summary}
                          </p>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                {uniqueVersions.map(version => {
                  const dataKey = `score_${version.replace(/\./g, '_')}`;
                  const color = versionColors[version] || '#22c55e';

                  return (
                    <Line
                      key={version}
                      type="monotone"
                      dataKey={dataKey}
                      stroke={color}
                      strokeWidth={2}
                      dot={{ fill: color, strokeWidth: 2, r: 4 }}
                      activeDot={{ r: 6, stroke: color, strokeWidth: 2 }}
                      connectNulls={true}
                      name={version}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex items-center justify-center h-full text-neutral-500 dark:text-neutral-400">
              <p className="text-sm">No evaluation data available for trend analysis</p>
            </div>
          )}
        </div>

        {/* Version legend - moved outside the chart container */}
        {Object.keys(versionColors).length > 0 && (
          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <span className="text-neutral-600 dark:text-neutral-400 font-medium">
              {Object.keys(versionColors).length > 1 ? 'Versions:' : 'Version:'}
            </span>
            {Object.entries(versionColors).map(([version, color]) => (
              <div key={version} className="flex items-center gap-1">
                <div
                  className="w-3 h-3 rounded-full border border-white"
                  style={{ backgroundColor: color }}
                />
                <span className="text-neutral-700 dark:text-neutral-300">{version}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border border-neutral-200 dark:border-neutral-700 rounded-xl bg-white dark:bg-neutral-900/40 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800">
          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Evaluation Feedback
          </h3>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Detailed feedback and tool usage for each completed task
          </p>
        </div>
        <div>
          <table className="min-w-full text-sm">
            <thead className="bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 text-xs uppercase">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Task</th>
                <th className="px-4 py-3 text-left font-semibold">Score</th>
                <th className="px-4 py-3 text-left font-semibold">Version</th>
                <th className="px-4 py-3 text-left font-semibold">Feedback</th>
                <th className="px-4 py-3 text-left font-semibold">Session Errors</th>
                <th className="px-4 py-3 text-left font-semibold">Completed</th>
                <th className="px-4 py-3 text-left font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {paginatedEvaluations.map((entry, idx) => {
                const percentage = Math.round(entry.score * 100);
                // Calculate the report number based on chronological order in scoreTrend
                const reportIndex = scoreTrend.findIndex(scoreEntry => scoreEntry.id === entry.id);
                const reportNumber = reportIndex >= 0 ? reportIndex + 1 : idx + 1;
                return (
                  <tr key={entry.id} className="bg-white dark:bg-neutral-900/30">
                    <td className="px-4 py-3 align-top">
                      <div className="text-xs text-neutral-700 dark:text-neutral-300">
                        {entry.summary}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-800 dark:text-neutral-200">
                      {percentage}%
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                      {entry.agentVersion || versionHistory?.currentVersion || 'v1.0'}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-700 dark:text-neutral-200 text-xs">
                      {entry.feedback ? (
                        <div>
                          <div className="mb-2">{entry.feedback}</div>
                          {entry.subscores && Object.keys(entry.subscores).length > 0 && (
                            <div className="mt-2 pt-2 border-t border-neutral-200 dark:border-neutral-700">
                              <div className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-1">
                                Subscores:
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {Object.entries(entry.subscores).map(([key, value]) => (
                                  <div
                                    key={key}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-neutral-100 dark:bg-neutral-800 text-xs"
                                  >
                                    <span className="font-medium text-neutral-700 dark:text-neutral-300">
                                      {key}:
                                    </span>
                                    <span className="text-neutral-600 dark:text-neutral-400">
                                      {typeof value === 'number'
                                        ? (value > 1 ? Math.round(value) : Math.round(value * 100)) + '%'
                                        : String(value)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-neutral-500">No feedback provided</span>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                      {sessionErrors[entry.id] ? (
                        <div className="space-y-2">
                          <div className="flex items-center gap-1 text-red-600 dark:text-red-400">
                            <AlertCircle size={14} />
                            <span className="font-medium">{sessionErrors[entry.id].errorCount} error{sessionErrors[entry.id].errorCount !== 1 ? 's' : ''}</span>
                          </div>
                          {sessionErrors[entry.id].errors.length > 0 && (
                            <div className="space-y-1">
                              {sessionErrors[entry.id].errors.map((error: any, idx: number) => (
                                <div key={idx} className="text-xs bg-red-50 dark:bg-red-900/20 p-2 rounded border border-red-200 dark:border-red-800">
                                  <div className="font-medium text-red-700 dark:text-red-300">{error.toolName}</div>
                                  <div className="text-neutral-600 dark:text-neutral-400 mt-1">
                                    <div className="font-medium">Input:</div>
                                    <pre className="text-xs overflow-x-auto whitespace-pre-wrap">{JSON.stringify(error.arguments, null, 2)}</pre>
                                  </div>
                                  <div className="text-neutral-600 dark:text-neutral-400 mt-1">
                                    <div className="font-medium">Output:</div>
                                    <pre className="text-xs overflow-x-auto whitespace-pre-wrap">{typeof error.result === 'string' ? error.result : JSON.stringify(error.result, null, 2)}</pre>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : entry.sessionId ? (
                        <span className="text-neutral-500 dark:text-neutral-500">No errors</span>
                      ) : (
                        <span className="text-neutral-400 dark:text-neutral-600">N/A</span>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                      {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : 'Unknown'}
                    </td>
                    <td className="px-4 py-3 align-top">
                      {entry.sessionId && entry.agentId ? (
                        <button
                          onClick={() => handleViewSession(entry.sessionId!, entry.agentId!)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                        >
                          <Eye size={14} />
                          View Session
                        </button>
                      ) : (
                        <span className="text-neutral-400 dark:text-neutral-600 text-xs">N/A</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination controls for Feedback Table */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-6 py-3 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900/20">
            <div className="text-xs text-neutral-600 dark:text-neutral-400">
              Showing {(evaluationPage - 1) * evaluationPageSize + 1} to{' '}
              {Math.min(evaluationPage * evaluationPageSize, scoreTrend.length)} of{' '}
              {scoreTrend.length} evaluations
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={() => setEvaluationPage(prev => Math.max(1, prev - 1))}
                disabled={evaluationPage === 1}
                className="p-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="text-xs text-neutral-600 dark:text-neutral-400">
                {evaluationPage} of {totalPages}
              </span>
              <button
                onClick={() => setEvaluationPage(prev => Math.min(totalPages, prev + 1))}
                disabled={evaluationPage === totalPages}
                className="p-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Session Viewer Dialog */}
      <SessionViewerDialog
        isOpen={viewerOpen}
        onClose={() => {
          setViewerOpen(false);
          setSelectedSession(null);
        }}
        session={selectedSession}
      />
    </div>
  );
}
