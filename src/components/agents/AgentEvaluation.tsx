import React, { useMemo, useState } from 'react';

import { BarChart3, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { Agent } from '../../stores/agentStore';
import { useChatStateStore } from '../../stores/chatStateStore';

interface AgentEvaluationProps {
  agent: Agent;
  versionHistory?: {
    agentId: string;
    versions: Array<{ version: string; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: string;
  } | null;
}

export function AgentEvaluation({ agent, versionHistory }: AgentEvaluationProps) {
  const chats = useChatStateStore(state => state.chats);

  // Evaluation pagination state
  const [evaluationPage, setEvaluationPage] = useState(1);
  const [evaluationPageSize] = useState(10);

  const evaluationEntries = useMemo(() => {
    if (!agent?.id)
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
      }>;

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
    }> = [];

    chats
      .filter(chat => {
        // Check if chat has agentId field, or fall back to checking first message's to.id
        return chat.agentId === agent.id || chat.messages?.[0]?.to?.id === agent.id;
      })
      .forEach(chat => {
        chat.messages?.forEach((message: any, index: number) => {
          if (!message || message.type !== 'tool' || !message.isHiddenFromUser) return;
          if (!message.content || typeof message.content !== 'string') return;

          try {
            const parsed = JSON.parse(message.content);
            if (parsed?.toolName !== 'conversation_complete') return;

            const structured = parsed?.result?.structuredContent;
            if (!structured || typeof structured !== 'object') return;

            const normalizedFromPayload = Number(structured.normalizedScore);
            const rawScore = Number(
              structured.confidenceScore ?? structured.score ?? normalizedFromPayload ?? 0
            );
            let normalizedScore = Number.isFinite(rawScore) ? rawScore : 0;
            if (normalizedScore > 1) normalizedScore = normalizedScore / 100;
            if (normalizedScore < 0) normalizedScore = 0;
            if (normalizedScore > 1) normalizedScore = 1;
            if (Number.isFinite(normalizedFromPayload)) {
              normalizedScore = Math.max(0, Math.min(1, normalizedFromPayload));
            }

            const toolsUsed = Array.isArray(structured.toolsUsed)
              ? structured.toolsUsed.filter((t: unknown) => typeof t === 'string')
              : [];

            entries.push({
              id: `${chat.id}-${message.id ?? index}`,
              summary:
                typeof structured.summary === 'string' && structured.summary.trim().length > 0
                  ? structured.summary
                  : chat.title || `Task ${entries.length + 1}`,
              score: normalizedScore,
              rawScore: Number.isFinite(rawScore) ? rawScore : 0,
              feedback: typeof structured.feedback === 'string' ? structured.feedback : '',
              toolsUsed,
              completedAt:
                structured.completedAt || message.timestamp || message.createdAt || chat.updatedAt,
              chatTitle: chat.title,
              agentVersion:
                typeof structured.agentVersion === 'string' ? structured.agentVersion : undefined,
            });
          } catch (error) {
            console.warn('Failed to parse evaluation entry from tool message:', error);
          }
        });
      });

    entries.sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateB - dateA;
    });

    return entries;
  }, [agent?.id, chats]);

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

  // Calculate weighted average trend data for line chart
  const trendData = useMemo(() => {
    if (scoreTrend.length === 0) return [];

    // Sort by completion time to create chronological trend
    const chronological = [...scoreTrend].sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateA - dateB;
    });

    const windowSize = 5; // Moving average window
    const trends = [];

    for (let i = 0; i < chronological.length; i++) {
      const start = Math.max(0, i - windowSize + 1);
      const window = chronological.slice(start, i + 1);

      // Calculate weighted average (more recent = higher weight)
      let weightedSum = 0;
      let totalWeight = 0;

      window.forEach((entry, idx) => {
        const weight = idx + 1; // Linear weighting: newer entries have higher weight
        weightedSum += entry.score * weight;
        totalWeight += weight;
      });

      const weightedAverage = weightedSum / totalWeight;

      const dateStr = chronological[i].completedAt
        ? new Date(chronological[i].completedAt).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
        : `Point ${i + 1}`;

      trends.push({
        x: i,
        y: Math.round(weightedAverage * 100), // Convert to percentage for Recharts
        score: Math.round(weightedAverage * 100),
        date: chronological[i].completedAt,
        dateLabel: dateStr,
        actualScore: Math.round(chronological[i].score * 100),
        summary: chronological[i].summary,
        agentVersion: chronological[i].agentVersion || 'Unknown',
        reportNumber: i + 1,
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
      const base = {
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
              Weighted Average Trend
            </h3>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Performance trend showing weighted averages over time for {agent.name}
            </p>
          </div>
        </div>
        <div className="h-48 relative">
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chartData}
                margin={{
                  top: 5,
                  right: 10,
                  left: 0,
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
                            Report #{data.reportNumber}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {data.fullDate}
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            Version: {activeVersion}
                          </p>
                          <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                            Score: {score}% (Actual: {actualScore}%)
                          </p>
                          <p className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                            {data.summary.slice(0, 50)}...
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
                      connectNulls={false}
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

          {/* Current weighted average display */}
          {trendData.length > 0 && (
            <div className="absolute top-4 right-4 bg-white dark:bg-neutral-800 rounded-lg px-3 py-2 shadow-sm border border-neutral-200 dark:border-neutral-700">
              <div className="text-xs text-neutral-600 dark:text-neutral-400">Current Trend</div>
              <div className="text-lg font-semibold text-emerald-600 dark:text-emerald-400">
                {trendData[trendData.length - 1]?.score}%
              </div>
            </div>
          )}

          {/* Version legend */}
          {Object.keys(versionColors).length > 1 && (
            <div className="mt-4 flex flex-wrap gap-3 text-xs">
              <span className="text-neutral-600 dark:text-neutral-400 font-medium">Versions:</span>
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
        <div className="overflow-auto max-h-96">
          <table className="min-w-full text-sm">
            <thead className="bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 text-xs uppercase">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">#</th>
                <th className="px-4 py-3 text-left font-semibold">Task</th>
                <th className="px-4 py-3 text-left font-semibold">Score</th>
                <th className="px-4 py-3 text-left font-semibold">Version</th>
                <th className="px-4 py-3 text-left font-semibold">Tools Used</th>
                <th className="px-4 py-3 text-left font-semibold">Feedback</th>
                <th className="px-4 py-3 text-left font-semibold">Completed</th>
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
                    <td className="px-4 py-3 align-top text-center text-neutral-600 dark:text-neutral-400 font-medium">
                      #{reportNumber}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="font-medium text-neutral-900 dark:text-neutral-100">
                        {entry.summary}
                      </div>
                      {entry.chatTitle && (
                        <div className="text-[11px] text-neutral-500 dark:text-neutral-500">
                          Chat: {entry.chatTitle}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-800 dark:text-neutral-200">
                      {percentage}%
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                      {entry.agentVersion || versionHistory?.currentVersion || 'v1.0'}
                    </td>
                    <td className="px-4 py-3 align-top">
                      {entry.toolsUsed.length === 0 ? (
                        <span className="text-xs text-neutral-500">None</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {entry.toolsUsed.map(tool => (
                            <span
                              key={tool}
                              className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 text-[11px]"
                            >
                              {tool}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-700 dark:text-neutral-200">
                      {entry.feedback ? (
                        entry.feedback
                      ) : (
                        <span className="text-xs text-neutral-500">No feedback provided</span>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                      {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : 'Unknown'}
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
    </div>
  );
}
