import { useCallback, useEffect, useMemo, useState } from 'react';

import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import type { SessionConversation } from '@aglit-ai/types';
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

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';
import { FlexibleTabs } from '../../../../components/layouts/FlexibleTabs';
import { SessionDialog } from '../../../../components/session-viewer/session-dialog/SessionDialog';
import api from '../../../../hooks/api';
import { Agent } from '../../../../stores/agentStore';
import { useSessionNavigationStore } from '../../../../stores/sessionNavigationStore';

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

type EvaluationEntry = {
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
  promptSetId?: string | null;
  promptId?: string | null;
  promptText?: string | null;
};

const TRY_AGAIN_MESSAGE = 'Try again';

interface PromptSetPrompt {
  id: string;
  phrase: string;
  description?: string | null;
}

interface PromptSet {
  id: string;
  name: string;
  description?: string | null;
  prompts: PromptSetPrompt[];
  metadata?: Record<string, any>;
  updatedAt?: string | null;
}

export function AgentEvaluation({
  agent,
  versionHistory,
  evaluationToolsEnabled,
  onEvaluationToolsToggle,
  evaluationToggleDisabled = false,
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
  const [retryProvider, setRetryProvider] = useState<'claude' | 'codex'>('codex');
  const [retryInitialSession, setRetryInitialSession] = useState<SessionConversation | null>(null);
  const [retryDialogKey, setRetryDialogKey] = useState(0);
  const [runEvaluationsDialog, setRunEvaluationsDialog] = useState<{
    isOpen: boolean;
    prompt: string;
    provider: 'claude' | 'codex';
    promptSetId?: string | null;
  } | null>(null);
  const evaluationSession = useMemo(() => {
    let serialized: string | null = null;
    try {
      serialized = `Agent under test:\n${JSON.stringify(agent, null, 2)}`;
    } catch (error) {
      console.warn('[AgentEvaluation] Failed to serialize agent context:', error);
    }
    return resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentEvaluator, serialized);
  }, [agent]);
  const [promptSets, setPromptSets] = useState<PromptSet[]>([]);
  const [promptSetsLoading, setPromptSetsLoading] = useState(false);
  const [promptSetDialogOpen, setPromptSetDialogOpen] = useState(false);
  const [activePromptSet, setActivePromptSet] = useState<PromptSet | null>(null);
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
        path: `/sessions/${sessionId}?agentId=${agentId}`,
      });
      return data?.conversation ?? null;
    } catch (error) {
      console.error('[AgentEvaluation] Failed to fetch session:', error);
      return null;
    }
  }, []);

  const detailTabs = useMemo(
    () => [
      { id: 'request', name: 'Last Request' },
      { id: 'scores', name: 'Scores' },
      { id: 'tools', name: 'Failed Tools' },
    ],
    []
  );

  const resolveRetryProvider = useCallback(
    (session?: SessionConversation | null): 'claude' | 'codex' => {
      const rawProvider =
        typeof session?.metadata?.provider === 'string'
          ? session.metadata.provider.toLowerCase()
          : '';

      if (rawProvider.includes('claude') || rawProvider.includes('anthropic')) {
        return 'claude';
      }

      if (rawProvider.includes('codex') || rawProvider.includes('openai')) {
        return 'codex';
      }

      return 'codex';
    },
    []
  );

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
                path: `/sessions/${evaluation.metadata.sessionId}/errors?agentId=${evaluation.metadata.agentId}`,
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

  useEffect(() => {
    if (!agent?.id) {
      setPromptSets([]);
      return;
    }

    const fetchPromptSets = async () => {
      setPromptSetsLoading(true);
      try {
        const data = await api.call<{ promptSets?: PromptSet[] }>({
          method: 'GET',
          path: `/agents/${agent.id}/prompt-sets`,
        });
        const normalized = Array.isArray(data.promptSets)
          ? data.promptSets.map(set => ({
              ...set,
              prompts: Array.isArray(set.prompts) ? set.prompts : [],
            }))
          : [];
        setPromptSets(normalized);
      } catch (error: any) {
        const message = typeof error?.message === 'string' ? error.message : '';
        if (message.includes('No route found')) {
          console.info('[AgentEvaluation] Prompt sets API unavailable; defaulting to empty prompt sets');
          setPromptSets([]);
        } else {
          console.warn('[AgentEvaluation] Failed to load prompt sets:', error);
          setPromptSets([]);
        }
      } finally {
        setPromptSetsLoading(false);
      }
    };

    void fetchPromptSets();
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
        promptSetId: metadata?.promptSetId ?? metadata?.prompt_set_id ?? null,
        promptId: metadata?.promptId ?? metadata?.prompt_id ?? null,
        promptText: metadata?.prompt ?? metadata?.promptText ?? null,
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
  }, [agent?.id, evaluationData, sessionErrors]);

  const hasEvaluationEntries = evaluationEntries.length > 0;

  const evaluationsByPromptSet = useMemo(() => {
    const map = new Map<string, EvaluationEntry[]>();
    evaluationEntries.forEach(entry => {
      if (!entry.promptSetId) {
        return;
      }
      const collection = map.get(entry.promptSetId) ?? [];
      collection.push(entry);
      map.set(entry.promptSetId, collection);
    });
    return map;
  }, [evaluationEntries]);

  const evaluationsByPromptId = useMemo(() => {
    const map = new Map<string, EvaluationEntry[]>();
    evaluationEntries.forEach(entry => {
      const promptKey = entry.promptId || entry.promptText;
      if (!promptKey) {
        return;
      }
      const collection = map.get(promptKey) ?? [];
      collection.push(entry);
      map.set(promptKey, collection);
    });
    return map;
  }, [evaluationEntries]);

  const handleRunEvaluations = useCallback(() => {
    if (!agent) {
      return;
    }

    const examplePhraseCandidates = Array.isArray(agent.examplePhrases)
      ? (agent.examplePhrases as Array<{ phrase?: string } | string>)
      : [];
    const examplePhrases = examplePhraseCandidates
      .map(phrase => {
        if (typeof phrase === 'string') {
          return phrase.trim();
        }
        const text = typeof phrase?.phrase === 'string' ? phrase.phrase : '';
        return text.trim();
      })
      .filter(Boolean);

    const phrasesSection =
      examplePhrases.length > 0
        ? examplePhrases.map((phrase, index) => `${index + 1}. ${phrase}`).join('\n')
        : 'No example phrases were provided. If necessary, identify representative tasks before testing.';

    const promptSegments = [
      `You are the Agent Evaluator. Run a comprehensive quality evaluation for the agent "${agent.name}" (ID: ${agent.id}).`,
      'For each example phrase below:\n- Use the `test_agent` tool to execute the agent with that phrase.\n- Wait 45–60 seconds for the run to complete and logs to flush.\n- Inspect the resulting session with `view_session`, capturing tool usage, errors, and responses.',
      `Example phrases:\n${phrasesSection}`,
      'While reviewing the runs, note:\n- Tool executions that failed or produced incorrect output.\n- Missing guardrails or risky behavior.\n- Latency, reasoning gaps, or other regressions.\n- Additional edge cases worth testing.',
      'After completing all runs, submit a consolidated evaluation with `submit_evaluation` that includes:\n- An overall score (0-100) with justification.\n- Specific feedback on failures and opportunities.\n- Recommendations for next steps or follow-up tests.',
    ];

    const provider = resolveRetryProvider();
    setRunEvaluationsDialog({
      isOpen: true,
      prompt: promptSegments.join('\n\n'),
      provider,
      promptSetId: null,
    });
  }, [agent, resolveRetryProvider]);

  const handleRunEvaluationsForPromptSet = useCallback(
    (promptSet: PromptSet) => {
      if (!agent) {
        return;
      }

      const phrases = promptSet.prompts
        .map(item => (item?.phrase || '').trim())
        .filter(Boolean);

      const phrasesSection =
        phrases.length > 0
          ? phrases.map((phrase, index) => `${index + 1}. ${phrase}`).join('\n')
          : 'This prompt set does not have any prompts yet. Add prompts before running evaluations.';

      const promptSegments = [
        `You are the Agent Evaluator. Run a targeted evaluation for the agent "${agent.name}" (ID: ${agent.id}) using the prompt set "${promptSet.name}" (ID: ${promptSet.id}).`,
        'For each prompt in the set:\n- Execute `test_agent` with the prompt.\n- Allow at least 45–60 seconds for logs to flush.\n- Inspect the resulting session via `view_session` and note failures, regressions, or guardrail gaps.',
        'When you call submit_evaluation, include promptSetId: "' + promptSet.id + '" in the metadata so feedback is associated with this set.',
        'Provide concise findings about success/failure per prompt and recommend follow-up actions.',
      ];

      const provider = resolveRetryProvider();
      setRunEvaluationsDialog({
        isOpen: true,
        prompt: promptSegments.join('\n\n'),
        provider,
        promptSetId: promptSet.id,
      });
    },
    [agent, resolveRetryProvider]
  );

  const handleOpenPromptSet = useCallback((promptSet: PromptSet) => {
    setActivePromptSet(promptSet);
    setPromptSetDialogOpen(true);
  }, []);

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

  const handleTryAgain = async (entry: EvaluationEntry) => {
    if (!entry.agentId) {
      return;
    }

    let conversation: SessionConversation | null = null;

    if (entry.sessionId) {
      const cacheKey = getSessionCacheKey(entry.sessionId, entry.agentId);
      conversation = sessionCache[cacheKey] || null;

      if (!conversation) {
        const fetchedConversation = await fetchSessionData(entry.sessionId, entry.agentId);
        if (fetchedConversation) {
          conversation = fetchedConversation;
          setSessionCache(prev => ({ ...prev, [cacheKey]: fetchedConversation }));
        }
      }
    }

    const provider = resolveRetryProvider(conversation);

    setRetryInitialSession(conversation);
    setRetryAgentId(entry.agentId);
    setRetryProvider(provider);
    setRetryDialogKey(prev => prev + 1);
    setRetryDialogOpen(true);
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

  const handleCloseDetails = () => {
    setDetailsOpen(false);
    setDetailsEntry(null);
    setDetailsSession(null);
    setDetailsError(null);
    setDetailsLoading(false);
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

  const totalPages = Math.ceil(scoreTrend.length / evaluationPageSize);

  const promptSetToggle =
    evaluationToggleDisabled
      ? null
      : (
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              {evaluationToolsEnabled ? 'Enabled' : 'Disabled'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={evaluationToolsEnabled}
              aria-label="Toggle Submit Evaluation tools"
              onClick={() => {
                onEvaluationToolsToggle(!evaluationToolsEnabled);
              }}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                evaluationToolsEnabled ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-700'
              } cursor-pointer`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  evaluationToolsEnabled ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        );

  const promptSetsSection = (
    <DetailSectionCard
      title="Prompt Sets"
      description="Group reusable prompts for structured evaluations."
      headerRight={promptSetToggle}
    >
      {promptSetsLoading ? (
        <div className="py-8 text-center text-sm text-neutral-500 dark:text-neutral-400">
          Loading prompt sets…
        </div>
      ) : promptSets.length === 0 ? (
        <div className="py-8 text-center text-sm text-neutral-500 dark:text-neutral-400">
          No prompt sets found. Create a prompt set to organize evaluation prompts.
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {promptSets.map(set => {
            const evaluationCount = evaluationsByPromptSet.get(set.id)?.length ?? 0;
            return (
              <button
                key={set.id}
                onClick={() => handleOpenPromptSet(set)}
                className="flex flex-col items-start gap-2 rounded-xl border border-neutral-200 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-sky-300 hover:shadow-md dark:border-neutral-700 dark:bg-neutral-900 dark:hover:border-sky-500/60"
              >
                <div className="text-sm font-semibold text-neutral-800 dark:text-neutral-100">
                  {set.name}
                </div>
                {set.description ? (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-2">
                    {set.description}
                  </p>
                ) : null}
                <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  {set.prompts.length} prompt{set.prompts.length === 1 ? '' : 's'} · {evaluationCount}{' '}
                  evaluation{evaluationCount === 1 ? '' : 's'}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </DetailSectionCard>
  );

  const activePromptSetEvaluations = useMemo(() => {
    if (!activePromptSet) {
      return [] as EvaluationEntry[];
    }
    const entries = evaluationsByPromptSet.get(activePromptSet.id) ?? [];
    return [...entries].sort((a, b) => {
      const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return dateB - dateA;
    });
  }, [activePromptSet, evaluationsByPromptSet]);

  const getLatestEvaluationForPrompt = useCallback(
    (prompt: PromptSetPrompt): EvaluationEntry | null => {
      const keys: string[] = [];
      if (prompt.id) {
        keys.push(prompt.id);
      }
      if (prompt.phrase) {
        keys.push(prompt.phrase);
      }
      for (const key of keys) {
        const entries = evaluationsByPromptId.get(key);
        if (entries && entries.length > 0) {
          return [...entries].sort((a, b) => {
            const dateA = a.completedAt ? new Date(a.completedAt).getTime() : 0;
            const dateB = b.completedAt ? new Date(b.completedAt).getTime() : 0;
            return dateB - dateA;
          })[0];
        }
      }
      return null;
    },
    [evaluationsByPromptId]
  );

  const handleClosePromptSetDialog = useCallback(() => {
    setPromptSetDialogOpen(false);
    setActivePromptSet(null);
  }, []);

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

  const evaluateHeaderButton = (
    <GradientButton
      onClick={handleRunEvaluations}
      disabled={Boolean(runEvaluationsDialog?.isOpen)}
      variant="secondary"
      size="sm"
    >
      Evaluate
    </GradientButton>
  );

  const dialogs = (
    <>
      <Dialog
        isOpen={detailsOpen}
        onClose={() => {
          setDetailsOpen(false);
          setDetailsEntry(null);
          setDetailsSession(null);
          setDetailsTab('request');
          setDetailsError(null);
        }}
        maxWidth="7xl"
        title={detailsEntry ? detailsEntry.summary : 'Evaluation Details'}
      >
        {detailsEntry ? (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-[2fr,1fr]">
              <div className="space-y-4">
                <div className="rounded-lg border border-blue-400/20 bg-slate-950/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs uppercase tracking-wide text-blue-200/80">
                        Evaluation Summary
                      </div>
                      <div className="mt-1 text-base font-semibold text-white">
                        {detailsEntry.chatTitle || detailsEntry.summary}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-blue-100/70">
                      <span className="rounded-full bg-blue-500/20 px-3 py-1 font-medium text-blue-100/90">
                        Score:{' '}
                        {typeof detailsEntry.score === 'number'
                          ? `${Math.round(detailsEntry.score * 100)}%`
                          : 'Pending'}
                      </span>
                      <span className="rounded-full border border-blue-500/30 px-3 py-1 font-medium text-blue-100/80">
                        {detailsEntry.toolsUsed.length} tools
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-blue-400/20 bg-slate-950/60 p-4 space-y-3">
                  <div className="text-xs uppercase tracking-wide text-blue-200/80">
                    Feedback Summary
                  </div>
                  <p className="text-sm leading-relaxed text-blue-100/90">
                    {detailsEntry.feedback || 'No feedback provided for this evaluation.'}
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <div className="text-xs uppercase tracking-wide text-blue-200/80">
                      Overall Score
                    </div>
                    <div className="mt-1 text-2xl font-semibold text-white">
                      {typeof detailsEntry.score === 'number'
                        ? `${Math.round(detailsEntry.score * 100)}%`
                        : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-wide text-blue-200/80">Completed</div>
                    <div className="mt-1 text-sm text-blue-100/90">
                      {detailsEntry.completedAt
                        ? new Date(detailsEntry.completedAt).toLocaleString()
                        : 'Unknown'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-wide text-blue-200/80">
                      Agent Version
                    </div>
                    <div className="mt-1 text-sm text-blue-100/90">
                      {detailsEntry.agentVersion || versionHistory?.currentVersion || 'v1.0'}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-blue-400/30 bg-white/5">
                  <FlexibleTabs
                    tabs={detailTabs}
                    activeTab={detailsTab}
                    onTabChange={tabId => setDetailsTab(tabId as typeof detailsTab)}
                    variant="pills"
                    tone="glass"
                    className="border-b border-white/10"
                  />
                  <div className="p-6">
                    {detailsTab === 'request' && (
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
                            {detailsEntry.sessionId
                              ? 'No user messages were found in this session.'
                              : 'Session data is not available for this evaluation.'}
                          </p>
                        )}
                      </div>
                    )}

                    {detailsTab === 'scores' && (
                      <div className="space-y-4">
                        <div>
                          <div className="text-xs uppercase tracking-wide text-blue-200/80">
                            Score Breakdown
                          </div>
                          <p className="mt-2 text-sm text-blue-100/80">{detailsEntry.summary}</p>
                          {typeof detailsEntry.score !== 'number' && (
                            <p className="mt-2 text-xs text-blue-100/60">
                              No quantitative score was recorded for this evaluation.
                            </p>
                          )}
                        </div>
                        {detailsEntry.subscores && Object.keys(detailsEntry.subscores).length > 0 ? (
                          <div className="grid gap-3 sm:grid-cols-2">
                            {Object.entries(detailsEntry.subscores).map(([key, value]) => (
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

                    {detailsTab === 'tools' && (
                      <div className="space-y-3">
                        <div className="text-xs uppercase tracking-wide text-blue-200/80">
                          Failed Tool Executions
                        </div>
                        {detailsEntry.sessionId ? (
                          (() => {
                            const errors = detailsEntry ? sessionErrors[detailsEntry.id] : undefined;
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
                                    <div className="font-semibold text-red-100">{errorRecord.toolName}</div>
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
          </div>
        ) : (
          <p className="text-sm text-blue-100/80">Select an evaluation to view its details.</p>
        )}
      </Dialog>

      {viewerOpen && selectedSession ? (
        <SessionDialog
          isOpen={viewerOpen}
          onClose={() => {
            setViewerOpen(false);
            setSelectedSession(null);
          }}
          agentId={selectedSession.agentId}
          provider={
            (selectedSession.metadata?.provider as 'claude' | 'codex' | undefined) ?? 'claude'
          }
          defaultModel={
            typeof selectedSession.metadata?.model === 'string'
              ? selectedSession.metadata.model
              : null
          }
          initialSession={selectedSession}
          allowSessionActions={false}
        />
      ) : null}
      {retryAgentId && (
        <SessionDialog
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
            typeof retryInitialSession?.metadata?.model === 'string'
              ? retryInitialSession.metadata.model
              : null
          }
          initialMessage={TRY_AGAIN_MESSAGE}
          autoLaunch
          initialSession={retryInitialSession}
        />
      )}
      {runEvaluationsDialog?.isOpen ? (
        <SessionDialog
          key="run-evaluations-dialog"
          isOpen={runEvaluationsDialog.isOpen}
          onClose={() => setRunEvaluationsDialog(null)}
          agentId={ROOT_AGENT_ID}
          provider={runEvaluationsDialog.provider}
          initialMessage={runEvaluationsDialog.prompt}
          autoLaunch
          sessionContext={evaluationSession.sessionContext}
          examplePhraseTagFilter={evaluationSession.examplePhraseTagFilter || undefined}
          messagePlaceholder="Running automated evaluations for this agent."
        />
      ) : null}
      {promptSetDialogOpen && activePromptSet ? (
        <Dialog
          isOpen={promptSetDialogOpen}
          onClose={handleClosePromptSetDialog}
          title={`${activePromptSet.name} Prompt Set`}
          maxWidth="5xl"
        >
          <div className="space-y-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-neutral-500 dark:text-neutral-300">
                Review prompts in this set, inspect recent evaluations, or run them all again with the Agent Evaluator.
              </p>
              <GradientButton
                onClick={() => handleRunEvaluationsForPromptSet(activePromptSet)}
                variant="primary"
                size="sm"
                disabled={Boolean(runEvaluationsDialog?.isOpen) || activePromptSet.prompts.length === 0}
              >
                Run Evaluations
              </GradientButton>
            </div>

            <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
              <table className="min-w-full text-sm">
                <thead className="bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold">Prompt</th>
                    <th className="px-4 py-3 text-left font-semibold">Last Evaluated</th>
                    <th className="px-4 py-3 text-left font-semibold">Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
                  {activePromptSet.prompts.map(prompt => {
                    const latest = getLatestEvaluationForPrompt(prompt);
                    return (
                      <tr key={prompt.id || prompt.phrase} className="bg-white dark:bg-neutral-900/30">
                        <td className="px-4 py-3 text-sm text-neutral-700 dark:text-neutral-200">
                          <div className="font-medium text-neutral-800 dark:text-neutral-100">
                            {prompt.phrase}
                          </div>
                          {prompt.description ? (
                            <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                              {prompt.description}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs text-neutral-600 dark:text-neutral-400 whitespace-nowrap">
                          {latest?.completedAt
                            ? new Date(latest.completedAt).toLocaleString()
                            : 'Not run yet'}
                        </td>
                        <td className="px-4 py-3 text-xs text-neutral-600 dark:text-neutral-400 whitespace-nowrap">
                          {typeof latest?.score === 'number'
                            ? `${Math.round(latest.score * 100)}%`
                            : '—'}
                        </td>
                      </tr>
                    );
                  })}
                  {activePromptSet.prompts.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3}
                        className="px-4 py-6 text-center text-sm text-neutral-500 dark:text-neutral-400"
                      >
                        This prompt set does not have any prompts yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>

            <div>
              <div className="flex items-center justify-between gap-3">
                <h4 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
                  Evaluation History
                </h4>
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  {activePromptSetEvaluations.length} evaluation
                  {activePromptSetEvaluations.length === 1 ? '' : 's'}
                </span>
              </div>
              {activePromptSetEvaluations.length > 0 ? (
                <div className="mt-3 space-y-3">
                  {activePromptSetEvaluations.map(entry => {
                    const canOpenSession = Boolean(entry.sessionId && entry.agentId);
                    return (
                      <div
                        key={entry.id}
                        className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-900"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                          <div>
                            <div className="text-sm font-semibold text-neutral-800 dark:text-neutral-100">
                              {entry.summary}
                            </div>
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              {entry.completedAt
                                ? new Date(entry.completedAt).toLocaleString()
                                : 'Unknown timestamp'}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-300">
                              Score:{' '}
                              {typeof entry.score === 'number'
                                ? `${Math.round(entry.score * 100)}%`
                                : 'Pending'}
                            </span>
                          </div>
                        </div>
                        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-300 line-clamp-3 whitespace-pre-wrap">
                          {entry.feedback || 'No feedback provided.'}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            onClick={() => handleOpenDetails(entry)}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
                          >
                            Details
                          </button>
                          <button
                            onClick={() =>
                              entry.sessionId &&
                              entry.agentId &&
                              handleViewSession(entry.sessionId, entry.agentId)
                            }
                            disabled={!canOpenSession}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            View
                          </button>
                          <button
                            onClick={() => handleTryAgain(entry)}
                            disabled={!canOpenSession}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Try Again
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
                  No evaluations have been recorded for this prompt set yet.
                </p>
              )}
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );

  if (!hasEvaluationEntries) {
    return (
      <>
        {dialogs}
        <div className="space-y-6 py-8 h-full overflow-y-auto">
          {promptSetsSection}
          <DetailSectionCard
            title="Evaluation History"
            description="Once this agent runs evaluations, scores and feedback will appear here."
            headerRight={evaluateHeaderButton}
          >
            <div className="py-12 text-center">
              <BarChart3 className="mx-auto mb-4 h-16 w-16 text-neutral-400 dark:text-neutral-500" />
              <h3 className="mb-2 text-lg font-medium text-neutral-900 dark:text-neutral-100">
                No Evaluations Yet
              </h3>
              <p className="mx-auto max-w-md text-sm text-neutral-600 dark:text-neutral-400">
                Run an evaluation to gather initial feedback for this agent.
              </p>
            </div>
          </DetailSectionCard>
        </div>
      </>
    );
  }

  return (
    <>
      {dialogs}
      <div className="space-y-6 py-8 h-full overflow-y-auto">
        {promptSetsSection}
        <DetailSectionCard
          title="Weighted Average Score"
          description={`A weighted score between 1-100 for ${agent.name} based on recent evaluations.`}
        >
          <div className="relative h-32">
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
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const data = payload[0].payload;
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
                        connectNulls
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
        </DetailSectionCard>

        <DetailSectionCard
          title="Evaluation Feedback"
          description="Review feedback quickly and open detailed evaluation context."
          headerRight={evaluateHeaderButton}
        >
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Feedback</th>
                  <th className="px-4 py-3 text-left font-semibold">Timestamp</th>
                  <th className="px-4 py-3 text-left font-semibold">Agent Version</th>
                  <th className="px-4 py-3 text-left font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
                {paginatedEvaluations.map(entry => {
                  const canOpenSession = Boolean(entry.sessionId && entry.agentId);
                  return (
                    <tr key={entry.id} className="bg-white dark:bg-neutral-900/30">
                      <td className="px-4 py-3 align-top text-neutral-700 dark:text-neutral-200 text-xs min-w-[280px] max-w-[520px]">
                        {entry.feedback ? (
                          <div className="line-clamp-3 leading-relaxed whitespace-pre-wrap">
                            {entry.feedback}
                          </div>
                        ) : (
                          <span className="text-neutral-500">No feedback provided</span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs whitespace-nowrap">
                        {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : 'Unknown'}
                      </td>
                      <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs whitespace-nowrap">
                        {entry.agentVersion || versionHistory?.currentVersion || 'v1.0'}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={() => handleOpenDetails(entry)}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
                          >
                            Details
                          </button>
                          <button
                            onClick={() =>
                              entry.sessionId &&
                              entry.agentId &&
                              handleViewSession(entry.sessionId, entry.agentId)
                            }
                            disabled={!canOpenSession}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            View
                          </button>
                          <button
                            onClick={() => handleTryAgain(entry)}
                            disabled={!canOpenSession}
                            className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Try Again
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
            <div className="mt-4 flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-xs text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900/20 dark:text-neutral-400">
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
        </DetailSectionCard>
      </div>
    </>
  );
}
const ROOT_AGENT_ID = 'root-agent';
