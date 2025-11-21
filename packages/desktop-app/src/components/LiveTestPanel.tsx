import { ROOT_AGENT_ID } from '@/components/session-viewer/session-dialog/types';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';

import { memo, useCallback, useMemo } from 'react';

import type { AgentConfig, ConversationSummary, RootAgentContextId } from '@aglit-ai/types';
import { RefreshCcw, Sparkles, X } from 'lucide-react';

import { DelegationRecord } from '../stores/delegationStore';
import { MCPTool } from '../types/toolTypes';
import {
  CustomConversationTag,
  RecentConversationContext,
  RecentConversationsPanel,
} from './RecentConversationsPanel';

export interface AgentHighlight {
  kind: 'agent';
  changeType: 'created' | 'updated';
  agent: AgentConfig;
  timestamp: number;
  sessionCreated?: boolean;
}

export interface ToolHighlight {
  kind: 'tool';
  changeType: 'created' | 'updated';
  tool: MCPTool & { updatedAt?: string | null; version?: number | null };
  timestamp: number;
  sessionCreated?: boolean;
}

export type BuilderHighlight = AgentHighlight | ToolHighlight;

interface LiveTestPanelProps {
  highlights: BuilderHighlight[];
  isLoading: boolean;
  onTestTool?: (tool: MCPTool) => void;
  onTestAgent?: (agent: AgentConfig, initialMessage?: string) => void;
  onClose?: () => void;
  fallbackExamplePhrases?: string[];
  delegationConnections?: {
    parent: DelegationRecord | null;
    children: DelegationRecord[];
  };
  currentSessionId?: string;
  onNavigateToSession?: (sessionId: string, agentId?: string) => void;
}

type CustomEntry = {
  summary: ConversationSummary;
  context: {
    customTag: CustomConversationTag;
    metadata?: Record<string, unknown>;
    isActive?: boolean;
    disabled?: boolean;
  };
};

const MAX_PHRASE_ENTRIES = 5;

type SummaryOverrides = Partial<Omit<ConversationSummary, 'id' | 'lastActivity'>> & {
  lastActivity?: Date | string | number;
};

const normalizeAgentExamplePhrases = (
  highlight: AgentHighlight | undefined,
  fallbackExamplePhrases: string[]
): string[] => {
  const collected: string[] = [];
  const seen = new Set<string>();

  const append = (value?: string | null) => {
    const normalized = (value || '').trim();
    if (!normalized) {
      return;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    collected.push(normalized);
  };

  if (highlight?.agent?.examplePhrases) {
    highlight.agent.examplePhrases.forEach(example => {
      if (!example) return;
      if (typeof example === 'string') {
        append(example);
        return;
      }
      if (typeof example === 'object') {
        append((example as { phrase?: string }).phrase);
      }
    });
  }

  fallbackExamplePhrases.forEach(append);
  return collected.slice(0, MAX_PHRASE_ENTRIES);
};

const normalizeToolExamplePhrases = (highlight: ToolHighlight | undefined): string[] => {
  if (!highlight?.tool) {
    return [];
  }

  const { examplePhrases } = highlight.tool as MCPTool & { examplePhrases?: unknown };
  if (!Array.isArray(examplePhrases)) {
    return [];
  }

  const collected: string[] = [];
  const seen = new Set<string>();
  examplePhrases.forEach(entry => {
    if (!entry) {
      return;
    }
    const normalized =
      typeof entry === 'string'
        ? entry.trim()
        : typeof entry === 'object' && typeof (entry as { phrase?: string }).phrase === 'string'
          ? (entry as { phrase: string }).phrase.trim()
          : '';

    if (!normalized) {
      return;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    collected.push(normalized);
  });

  return collected.slice(0, MAX_PHRASE_ENTRIES);
};

const toConversationSummary = (id: string, params: SummaryOverrides): ConversationSummary => {
  const now = new Date();
  return {
    id,
    agentId: params.agentId ?? 'unknown-agent',
    agentName: params.agentName ?? 'Agent',
    title: params.title ?? 'Live Test',
    lastActivity:
      params.lastActivity instanceof Date
        ? params.lastActivity
        : params.lastActivity
          ? new Date(params.lastActivity)
          : now,
    messageCount: params.messageCount ?? 0,
    toolExecutionCount: params.toolExecutionCount ?? 0,
    hasErrors: params.hasErrors ?? false,
    hasPendingApproval: params.hasPendingApproval,
    pausedAction: params.pausedAction ?? null,
    preview: params.preview,
  };
};

export const LiveTestPanel = memo(function LiveTestPanel({
  highlights,
  isLoading,
  onTestTool,
  onTestAgent,
  onClose,
  fallbackExamplePhrases = [],
  delegationConnections = { parent: null, children: [] },
  currentSessionId,
  onNavigateToSession,
}: LiveTestPanelProps) {
  const agentHighlight = useMemo(
    () => highlights.find(item => item.kind === 'agent') as AgentHighlight | undefined,
    [highlights]
  );

  const toolHighlight = useMemo(
    () => highlights.find(item => item.kind === 'tool') as ToolHighlight | undefined,
    [highlights]
  );

  const agentExamplePhrases = useMemo(
    () => normalizeAgentExamplePhrases(agentHighlight, fallbackExamplePhrases),
    [agentHighlight, fallbackExamplePhrases]
  );

  const toolExamplePhrases = useMemo(
    () => normalizeToolExamplePhrases(toolHighlight),
    [toolHighlight]
  );

  const agentEntries: CustomEntry[] = useMemo(() => {
    if (!agentHighlight) {
      return [];
    }

    const agentName = agentHighlight.agent.name || 'Agent';
    const updatedAt = agentHighlight.agent.updatedAt || agentHighlight.timestamp;
    const baseId = `agent-test:${agentHighlight.agent.id || 'unknown'}`;
    const basePreview =
      agentHighlight.changeType === 'created'
        ? `Validate the newly proposed configuration for ${agentName}.`
        : `Confirm the updated behaviour for ${agentName}.`;

    const entries: CustomEntry[] = [];

    entries.push({
      summary: toConversationSummary(`${baseId}:overview`, {
        agentId: ROOT_AGENT_ID,
        agentName: 'Aglit Assistant',
        title: `Quick test: ${agentName}`,
        lastActivity: updatedAt,
        preview: basePreview,
      }),
      context: {
        customTag: 'agent-test',
        metadata: {
          initialMessage: '',
          badge: agentHighlight.changeType === 'created' ? 'New agent' : 'Updated agent',
          statusLabel: 'Ready to start',
          agentId: agentHighlight.agent.id,
        },
      },
    });

    agentExamplePhrases.forEach((phrase, index) => {
      entries.push({
        summary: toConversationSummary(`${baseId}:phrase:${index}`, {
          agentId: ROOT_AGENT_ID,
          agentName: 'Aglit Assistant',
          title: phrase,
          lastActivity: updatedAt,
          preview: `Launch a quick test using this prompt with ${agentName}.`,
        }),
        context: {
          customTag: 'agent-test',
          metadata: {
            initialMessage: phrase,
            badge: agentHighlight.changeType === 'created' ? 'New agent' : 'Updated agent',
            statusLabel: 'Ready to start',
            agentId: agentHighlight.agent.id,
          },
        },
      });
    });

    return entries;
  }, [agentExamplePhrases, agentHighlight]);

  const toolEntries: CustomEntry[] = useMemo(() => {
    if (!toolHighlight) {
      return [];
    }

    const toolName = toolHighlight.tool.name || toolHighlight.tool.id || 'Tool';
    const updatedAt = toolHighlight.tool.updatedAt || toolHighlight.timestamp;
    const baseId = `tool-test:${toolHighlight.tool.id || 'unknown'}`;
    const basePreview =
      toolHighlight.changeType === 'created'
        ? `Run the new ${toolName} before approving.`
        : `Re-test ${toolName} with the latest updates.`;

    const entries: CustomEntry[] = [];

    entries.push({
      summary: toConversationSummary(`${baseId}:overview`, {
        agentId: ROOT_AGENT_ID,
        agentName: 'Aglit Assistant',
        title: `Evaluate: ${toolName}`,
        lastActivity: updatedAt,
        preview: basePreview,
      }),
      context: {
        customTag: 'tool-test',
        metadata: {
          badge: toolHighlight.changeType === 'created' ? 'New tool' : 'Updated tool',
          statusLabel: 'Ready to start',
          toolId: toolHighlight.tool.id,
        },
      },
    });

    toolExamplePhrases.forEach((phrase, index) => {
      entries.push({
        summary: toConversationSummary(`${baseId}:phrase:${index}`, {
          agentId: ROOT_AGENT_ID,
          agentName: 'Aglit Assistant',
          title: phrase,
          lastActivity: updatedAt,
          preview: `Use the proposed configuration to handle: ${phrase}`,
        }),
        context: {
          customTag: 'tool-test',
          metadata: {
            badge: toolHighlight.changeType === 'created' ? 'New tool' : 'Updated tool',
            statusLabel: 'Ready to start',
            toolId: toolHighlight.tool.id,
            initialMessage: phrase,
          },
        },
      });
    });

    return entries;
  }, [toolExamplePhrases, toolHighlight]);

  const delegationEntries: CustomEntry[] = useMemo(() => {
    const entries: CustomEntry[] = [];
    const parentRecord = delegationConnections?.parent;
    const childRecords = delegationConnections?.children || [];

    if (parentRecord && parentRecord.parentSessionId !== currentSessionId) {
      entries.push({
        summary: toConversationSummary(`delegation-parent:${parentRecord.parentSessionId}`, {
          agentId: parentRecord.parentAgentId,
          agentName: parentRecord.parentAgentName || 'Parent session',
          title: parentRecord.parentAgentName
            ? `Return to ${parentRecord.parentAgentName}`
            : 'Return to originating session',
          lastActivity: parentRecord.completedAt || parentRecord.startedAt,
          preview: 'Navigate back to the workflow that delegated to this chat.',
        }),
        context: {
          customTag: 'delegation-parent',
          metadata: {
            sessionId: parentRecord.parentSessionId,
            agentId: parentRecord.parentAgentId,
            badge: 'Delegation',
            statusLabel: parentRecord.status === 'ended' ? 'Completed' : 'In progress',
          },
        },
      });
    }

    childRecords.forEach(record => {
      const sessionId = record.childSessionId || null;
      const agentName = record.childAgentName || record.targetAgentName || 'Delegated agent';
      const statusLabel =
        record.status === 'ended' ? 'Completed' : sessionId ? 'In progress' : 'Starting…';

      entries.push({
        summary: toConversationSummary(`delegation-child:${record.id}`, {
          agentId: record.childAgentId || record.targetAgentId || 'delegated-agent',
          agentName,
          title: agentName,
          lastActivity: record.completedAt || record.startedAt,
          preview: sessionId
            ? 'View the delegated conversation.'
            : 'Waiting for delegated agent to start…',
        }),
        context: {
          customTag: 'delegation-child',
          metadata: {
            sessionId,
            agentId: record.childAgentId || record.targetAgentId,
            badge: 'Delegation',
            statusLabel,
          },
          isActive: record.status === 'running',
          disabled: !sessionId,
        },
      });
    });

    return entries;
  }, [currentSessionId, delegationConnections]);

  const customEntries = useMemo(
    () => [...agentEntries, ...toolEntries, ...delegationEntries],
    [agentEntries, toolEntries, delegationEntries]
  );

  const handleConversationSelection = useCallback(
    (summary: ConversationSummary, context: RecentConversationContext) => {
      if (context.metadata && typeof context.metadata === 'object') {
        const metadata = context.metadata as Record<string, unknown>;

        if (context.customTag === 'agent-test' && agentHighlight && onTestAgent) {
          const initialMessage =
            typeof metadata.initialMessage === 'string' ? metadata.initialMessage.trim() : '';
          onTestAgent(agentHighlight.agent, initialMessage || undefined);
          return;
        }

        if (context.customTag === 'tool-test' && toolHighlight && onTestTool) {
          onTestTool(toolHighlight.tool);
          return;
        }

        if (
          (context.customTag === 'delegation-child' || context.customTag === 'delegation-parent') &&
          onNavigateToSession
        ) {
          const targetSessionId =
            typeof metadata.sessionId === 'string' ? metadata.sessionId : undefined;
          const agentId = typeof metadata.agentId === 'string' ? metadata.agentId : undefined;
          if (targetSessionId) {
            onNavigateToSession(targetSessionId, agentId);
          }
          return;
        }

        if (typeof (metadata as { onClick?: () => void }).onClick === 'function') {
          (metadata as { onClick: () => void }).onClick();
          return;
        }
      }

      if (onNavigateToSession) {
        onNavigateToSession(summary.id, summary.agentId);
      }
    },
    [agentHighlight, onNavigateToSession, onTestAgent, onTestTool, toolHighlight]
  );

  const showEmptyState = !isLoading && customEntries.length === 0;

  return (
    <div className="flex h-full flex-col rounded-2xl border border-blue-500/30 bg-slate-900 shadow-[0_0_45px_rgba(59,130,246,0.18)]">
      <div className="flex items-start justify-between gap-3 px-4 pt-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-blue-200">
            <Sparkles className="h-4 w-4 animate-pulse" />
            Live Tests & Delegations
          </div>
          <p className="mt-1 text-xs text-blue-200/70">
            Prepared chats launch when selected. Delegated sessions appear here automatically.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isLoading && <RefreshCcw className="h-4 w-4 animate-spin text-blue-200/70" />}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 hover:bg-slate-800 transition-colors"
              aria-label="Close"
            >
              <X className="h-4 w-4 text-blue-200/70" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 flex-1 overflow-hidden px-2 pb-3">
        <RecentConversationsPanel
          onConversationClick={handleConversationSelection}
          customEntries={customEntries}
          includeRecentHistory={false}
          includeActiveSessions={false}
          hideHeader
          emptyStateMessage="No live tests or delegations yet"
        />
      </div>

      {showEmptyState && (
        <div className="px-4 pb-4 text-[11px] text-blue-200/60">
          Once you propose an update or delegate to another agent, quick-launch chats will appear
          here.
        </div>
      )}
    </div>
  );
});
