import { useCallback, useEffect, useMemo, useState } from 'react';

import { SessionConversation, Provider as SessionProvider } from '@aglit-ai/types';
import { ChatDialog } from '../../../../components/chat/dialog/ChatDialog';
import api from '../../../../hooks/api';
import { Agent } from '../../../../stores/agentStore';
import { useSessionNavigationStore } from '../../../../stores/sessionNavigationStore';
import { EvaluationDetailsDialog } from './EvaluationDetailsDialog';
import { EvaluationFeedbackTable } from './EvaluationFeedbackTable';
import { EvaluationTrendCard } from './EvaluationTrendCard';

interface AgentEvaluationProps {
  agent: Agent;
  versionHistory?: {
    agentId: string;
    versions: Array<{ version: string; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: string;
  } | null;
  evaluationToolsEnabled: boolean;
  onEvaluationToolsToggle: (enabled: boolean) => void;
  evaluationToggleDisabled?: boolean;
}

export type EvaluationEntry = {
  id: string;
  summary: string;
  score: number | null;
  rawScore: number | null;
  feedback: string;
  toolsUsed: string[];
  completedAt?: string;
  chatTitle?: string;
  agentVersion?: string;
  subscores?: Record<string, any>;
  sessionId?: string;
  agentId?: string;
};

const TRY_AGAIN_MESSAGE = 'Replay';

export function AgentEvaluation({
  agent,
  versionHistory,
  evaluationToolsEnabled: _evaluationToolsEnabled,
  onEvaluationToolsToggle: _onEvaluationToolsToggle,
  evaluationToggleDisabled: _evaluationToggleDisabled = false,
}: AgentEvaluationProps) {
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
  const [sessionErrors, setSessionErrors] = useState<
    Record<
      string,
      {
        errorCount: number;
        errors: Array<{
          toolName: string;
          timestamp: Date;
          arguments: Record<string, any>;
          result: any;
        }>;
      }
    >
  >({});

  // Session viewer state
  const [viewerOpen, setViewerOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SessionConversation | null>(null);
  const [sessionCache, setSessionCache] = useState<Record<string, SessionConversation>>({});

  // Evaluation details dialog state
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsEntry, setDetailsEntry] = useState<EvaluationEntry | null>(null);
  const [detailsSession, setDetailsSession] = useState<SessionConversation | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [detailsTab, setDetailsTab] = useState<'request' | 'scores' | 'tools'>('request');
  const [retryDialogOpen, setRetryDialogOpen] = useState(false);
  const [retryAgentId, setRetryAgentId] = useState<string | null>(null);
  const [retryProvider, setRetryProvider] = useState<SessionProvider>('codex');
  const [retryInitialSession, setRetryInitialSession] = useState<SessionConversation | null>(null);
  const [retryDialogKey, setRetryDialogKey] = useState(0);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);

  const getSessionCacheKey = useCallback((sessionId: string, agentId: string) => {
    return `${agentId}::${sessionId}`;
  }, []);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    setRetryAgentId(pendingNavigation.agentId);
    setRetryProvider(pendingNavigation.provider);
    setRetryInitialSession(pendingNavigation.session);
    setRetryDialogKey(prev => prev + 1);
    setRetryDialogOpen(true);
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation]);

  const fetchSessionData = useCallback(async (sessionId: string, agentId: string) => {
    try {
      const data = await api.call<{ conversation?: SessionConversation }>({
        method: 'GET',
        path: `/chats/${sessionId}?agentId=${agentId}`,
      });
      return data?.conversation ?? null;
    } catch (error) {
      console.error('[AgentEvaluation] Failed to fetch session:', error);
      return null;
    }
  }, []);

  // Fetch evaluations from API
  useEffect(() => {
    if (!agent?.id) return;

    const fetchEvaluations = async () => {
      try {
        console.log('[AgentEvaluation] Fetching evaluations for agent:', agent.id);
        const data = await api.call<{
          evaluations: any[];
          summary?: { total: number; unaddressed: number; addressed: number };
        }>({
          method: 'GET',
          path: `/agents/${agent.id}/evaluations?includeAddressed=true`,
        });
        console.log('[AgentEvaluation] Received evaluation data:', data);
        setEvaluationData({
          evaluations: data.evaluations || [],
          summary: data.summary || { total: 0, unaddressed: 0, addressed: 0 },
        });

        const errorsMap: Record<string, any> = {};
        for (const evaluation of data.evaluations) {
          if (evaluation.metadata?.sessionId && evaluation.metadata?.agentId) {
            try {
              const errorData = await api.call<any>({
                method: 'GET',
                path: `/chats/${evaluation.metadata.sessionId}/errors?agentId=${evaluation.metadata.agentId}`,
              });
              errorsMap[evaluation.id] = errorData;
            } catch (error) {
              console.warn(
                `[AgentEvaluation] Failed to fetch errors for session ${evaluation.metadata.sessionId}:`,
                error
              );
            }
          }
        }
        setSessionErrors(errorsMap);
      } catch (error) {
        console.error('[AgentEvaluation] Failed to fetch evaluations:', error);
      }
    };

    void fetchEvaluations();
  }, [agent?.id]);

  const evaluationEntries = useMemo(() => {
    console.log(
      '[AgentEvaluation] Building evaluation entries. Agent ID:',
      agent?.id,
      'Evaluation data:',
      evaluationData
    );

    if (!agent?.id || !evaluationData?.evaluations) {
      console.log('[AgentEvaluation] No data available - returning empty array');
      return [] as EvaluationEntry[];
    }

    const normalizeCandidate = (value: unknown): number | null => {
      if (value === null || value === undefined) {
        return null;
      }

      let parsedValue = value;

      if (typeof parsedValue === 'string') {
        const trimmed = parsedValue.trim();
        if (!trimmed) {
          return null;
        }

        const percentageMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)%$/);
        if (percentageMatch) {
          parsedValue = Number(percentageMatch[1]) / 100;
        } else {
          parsedValue = Number(trimmed);
        }
      }

      const numeric = Number(parsedValue);
      if (!Number.isFinite(numeric)) {
        return null;
      }

      const normalized = numeric > 1 ? numeric / 100 : numeric;
      if (!Number.isFinite(normalized)) {
        return null;
      }

      return Math.max(0, Math.min(1, normalized));
    };

    const deriveScore = (
      metadata: Record<string, any> | undefined,
      evaluationId: string,
      evaluationText?: string
    ): number | null => {
      if (!metadata) {
        const errors = sessionErrors[evaluationId];
        return errors && errors.errorCount > 0 ? 0 : null;
      }

      const candidateKeys = [
        'overallScore',
        'overall_score',
        'score',
        'normalizedScore',
        'normalized_score',
        'rawScore',
        'raw_score',
      ];

      for (const key of candidateKeys) {
        const normalized = normalizeCandidate(metadata[key]);
        if (normalized !== null) {
          return normalized;
        }
      }

      const nestedCandidates = [
        metadata?.result?.overallScore,
        metadata?.result?.score,
        metadata?.result?.normalizedScore,
        metadata?.evaluation?.overallScore,
        metadata?.evaluation?.score,
        metadata?.evaluation?.normalizedScore,
        metadata?.evaluationResult?.overallScore,
        metadata?.evaluationResult?.score,
        metadata?.evaluationResult?.normalizedScore,
      ];

      for (const value of nestedCandidates) {
        const normalized = normalizeCandidate(value);
        if (normalized !== null) {
          return normalized;
        }
      }

      if (typeof metadata.success === 'boolean') {
        return metadata.success ? 1 : 0;
      }

      if (metadata.status && typeof metadata.status === 'string') {
        const status = metadata.status.toLowerCase();
        if (status.includes('fail') || status.includes('error')) {
          return 0;
        }
        if (status.includes('success') || status.includes('complete')) {
          return 1;
        }
      }

      if (metadata.outcome && typeof metadata.outcome === 'string') {
        const outcome = metadata.outcome.toLowerCase();
        if (outcome.includes('fail') || outcome.includes('error')) {
          return 0;
        }
      }

      if (metadata.subscores && typeof metadata.subscores === 'object') {
        const numericValues = Object.values(metadata.subscores)
          .map(value => normalizeCandidate(value))
          .filter((value): value is number => value !== null);

        if (numericValues.length > 0) {
          const average =
            numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length;
          if (Number.isFinite(average)) {
            return Math.max(0, Math.min(1, average));
          }
        }
      }

      const errors = sessionErrors[evaluationId];
      if (errors && errors.errorCount > 0) {
        return 0;
      }

      if (evaluationText) {
        const scoreLabelMatch = evaluationText.match(/score[:\s]+(-?\d+(?:\.\d+)?)/i);
        if (scoreLabelMatch) {
          const normalized = normalizeCandidate(scoreLabelMatch[1]);
          if (normalized !== null) {
            return normalized;
          }
        }

        const fractionMatch = evaluationText.match(/(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)/);
        if (fractionMatch) {
          const numerator = Number(fractionMatch[1]);
          const denominator = Number(fractionMatch[2]);
          if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0) {
            const normalized = normalizeCandidate(numerator / denominator);
            if (normalized !== null) {
              return normalized;
            }
          }
        }

        const evaluationLower = evaluationText.toLowerCase();
        const failureKeywordPresent =
          (evaluationLower.includes('failed') || evaluationLower.includes('failure')) &&
          !evaluationLower.includes('no failure') &&
          !evaluationLower.includes('no failures') &&
          !evaluationLower.includes('without failure');
        const errorKeywordPresent =
          evaluationLower.includes('error') &&
          !evaluationLower.includes('no error') &&
          !evaluationLower.includes('no errors') &&
          !evaluationLower.includes('without error');
        const indicatesError =
          failureKeywordPresent ||
          errorKeywordPresent ||
          evaluationLower.includes('did not complete') ||
          evaluationLower.includes('unable to');

        if (indicatesError) {
          return 0;
        }

        const indicatesSuccess =
          evaluationLower.includes('successfully completed') ||
          evaluationLower.includes('completed successfully') ||
          evaluationLower.includes('succeeded');

        if (indicatesSuccess) {
          return 1;
        }
      }

      return null;
    };

    const entries: EvaluationEntry[] = [];

    // Transform evaluation data into evaluation entries
    evaluationData.evaluations.forEach(item => {
      const metadata = item.metadata as Record<string, any> | undefined;
      const evaluationText =
        typeof metadata?.summary === 'string' && metadata.summary.trim().length > 0
          ? metadata.summary
          : item.evaluation;
      const normalizedScore = deriveScore(metadata, item.id, evaluationText);

      entries.push({
        id: item.id,
        summary: metadata?.summary || item.evaluation || 'Evaluation',
        score: normalizedScore,
        rawScore: typeof normalizedScore === 'number' ? Math.round(normalizedScore * 100) : null,
        feedback: item.evaluation,
        toolsUsed: metadata?.toolsUsed || [],
        completedAt: item.createdAt,
        chatTitle: metadata?.chatTitle,
        agentVersion: metadata?.version,
        subscores: metadata?.subscores,
        sessionId: metadata?.sessionId,
        agentId: metadata?.agentId,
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
    //         if (parsed?.toolName !== 'p1_system_finalize_task') return;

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
  }, [agent?.id, evaluationData, sessionErrors]);

  const hasEvaluationEntries = evaluationEntries.length > 0;

  // Handle viewing session
  const handleViewSession = async (sessionId: string, agentId: string) => {
    const cacheKey = getSessionCacheKey(sessionId, agentId);
    const cached = sessionCache[cacheKey];
    if (cached) {
      setSelectedSession(cached);
      setViewerOpen(true);
      return;
    }

    const conversation = await fetchSessionData(sessionId, agentId);
    if (conversation) {
      setSessionCache(prev => ({ ...prev, [cacheKey]: conversation }));
      setSelectedSession(conversation);
      setViewerOpen(true);
    }
  };

  const handleOpenDetails = (entry: EvaluationEntry) => {
    setDetailsEntry(entry);
    setDetailsSession(null);
    setDetailsTab('request');
    setDetailsError(null);
    setDetailsLoading(false);
    setDetailsOpen(true);

    if (!(entry.sessionId && entry.agentId)) {
      return;
    }

    const cacheKey = getSessionCacheKey(entry.sessionId, entry.agentId);
    const cached = sessionCache[cacheKey];
    if (cached) {
      setDetailsSession(cached);
      return;
    }

    setDetailsLoading(true);
    fetchSessionData(entry.sessionId, entry.agentId)
      .then(conversation => {
        if (conversation) {
          setSessionCache(prev => ({ ...prev, [cacheKey]: conversation }));
          setDetailsSession(conversation);
        } else {
          setDetailsError('Unable to load session details for this evaluation.');
        }
      })
      .catch(error => {
        console.error('[AgentEvaluation] Failed to load session details:', error);
        setDetailsError('Unable to load session details for this evaluation.');
      })
      .finally(() => {
        setDetailsLoading(false);
      });
  };

  const lastUserRequest = useMemo(() => {
    if (!detailsSession?.messages) {
      return null;
    }

    for (let index = detailsSession.messages.length - 1; index >= 0; index -= 1) {
      const message = detailsSession.messages[index];
      if (message.role === 'user') {
        return message;
      }
    }

    return null;
  }, [detailsSession]);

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

  // Calculate weighted average trend data for line chart (aggregated by day)
  const trendData = useMemo(() => {
    const scoredEntries = scoreTrend.filter(
      entry => typeof entry.score === 'number' && Number.isFinite(entry.score)
    );
    if (scoredEntries.length === 0) return [];

    // Sort by completion time to create chronological trend
    const chronological = [...scoredEntries].sort((a, b) => {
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
        weightedSum += (entry.score as number) * weight;
        totalWeight += weight;
      });

      const weightedAverage = totalWeight > 0 ? weightedSum / totalWeight : 0;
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

      const weightedAverage = totalWeight > 0 ? weightedSum / totalWeight : 0;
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

  const handleCloseDetails = () => {
    setDetailsOpen(false);
    setDetailsEntry(null);
    setDetailsSession(null);
    setDetailsTab('request');
    setDetailsError(null);
  };

  const defaultVersionLabel = versionHistory?.currentVersion || 'v1.0';

  const dialogs = (
    <>
      <EvaluationDetailsDialog
        isOpen={detailsOpen}
        entry={detailsEntry}
        lastUserRequest={lastUserRequest}
        sessionErrors={sessionErrors}
        defaultAgentVersion={defaultVersionLabel}
        detailsLoading={detailsLoading}
        detailsError={detailsError}
        activeTab={detailsTab}
        onTabChange={tab => setDetailsTab(tab)}
        onClose={handleCloseDetails}
      />

      {viewerOpen && selectedSession ? (
        <ChatDialog
          isOpen={viewerOpen}
          onClose={() => {
            setViewerOpen(false);
            setSelectedSession(null);
          }}
          agentId={selectedSession.agentId}
          provider={
            (selectedSession.sessionContext?.provider as 'claude' | 'codex' | undefined) ?? 'claude'
          }
          defaultModel={
            typeof selectedSession.sessionContext?.model === 'string'
              ? selectedSession.sessionContext.model
              : null
          }
          initialSession={selectedSession}
          allowSessionActions={false}
        />
      ) : null}
      {retryAgentId && (
        <ChatDialog
          key={retryDialogKey}
          isOpen={retryDialogOpen}
          onClose={() => {
            setRetryDialogOpen(false);
            setRetryAgentId(null);
            setRetryInitialSession(null);
          }}
          agentId={retryAgentId}
          provider={retryProvider}
          defaultModel={
            typeof retryInitialSession?.sessionContext?.model === 'string'
              ? retryInitialSession.sessionContext.model
              : null
          }
          initialMessage={TRY_AGAIN_MESSAGE}
          autoLaunch
          initialSession={retryInitialSession}
        />
      )}
    </>
  );

  if (!hasEvaluationEntries) {
    return <>{dialogs}</>;
  }

  return (
    <>
      {dialogs}
      <div className="space-y-6 py-8 h-full overflow-y-auto">
        <EvaluationTrendCard
          agentName={agent.name ?? 'Agent'}
          chartData={chartData}
          uniqueVersions={uniqueVersions}
          versionColors={versionColors}
        />

        <EvaluationFeedbackTable
          entries={paginatedEvaluations}
          versionFallback={versionHistory?.currentVersion}
          totalEntries={scoreTrend.length}
          page={evaluationPage}
          pageSize={evaluationPageSize}
          onPageChange={page => setEvaluationPage(page)}
          onOpenDetails={handleOpenDetails}
          onViewSession={entry => {
            if (entry.sessionId && entry.agentId) {
              void handleViewSession(entry.sessionId, entry.agentId);
            }
          }}
        />
      </div>
    </>
  );
}
