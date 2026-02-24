import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { AgentFact, AgentShortcut } from '@aglit-ai/types';
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Lightbulb,
  MessageSquareText,
  Pencil,
  Pin,
  Plus,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';

import { getApiUrl } from '../../../config/api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { Dialog } from '../../Dialog';

const ITEMS_PER_PAGE = 5;
const formatTimestamp = (value?: string) => {
  if (!value) return 'Unknown time';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
};

// Pagination component - compact
function Pagination({
  currentPage,
  totalPages,
  onPageChange,
}: {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-center gap-1.5 pt-2">
      <button
        type="button"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={currentPage === 1}
        className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <ChevronLeft className="w-3.5 h-3.5" />
      </button>
      <span className="text-[10px] text-slate-500">
        {currentPage}/{totalPages}
      </span>
      <button
        type="button"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={currentPage === totalPages}
        className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

// Tab header with description and create button - compact
function TabHeader({
  description,
  onCreateClick,
  createLabel = 'Create',
  showCreate = true,
}: {
  description: string;
  onCreateClick?: () => void;
  createLabel?: string;
  showCreate?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 mb-2">
      <p className="text-[11px] text-slate-500 flex-1">{description}</p>
      {showCreate && onCreateClick && (
        <button
          type="button"
          onClick={onCreateClick}
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-medium transition-colors shrink-0"
        >
          <Plus className="w-2.5 h-2.5" />
          {createLabel}
        </button>
      )}
    </div>
  );
}

export type AgentMemoryTab = 'learnings' | 'facts' | 'shortcuts' | 'mishearings' | 'proposals';

interface EntityMemory {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

interface ToolShortcut {
  toolId: string;
  toolName: string;
  utterance: string;
  fixedInputs?: Record<string, unknown>;
  spokenOverview?: string;
}

interface AgentLearningProposal {
  id?: string;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  createdAt?: string;
  summary?: string;
  memory?: string;
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrases?: string[];
  shortcuts?: Array<{
    toolId: string;
    utterances: string[];
    spokenOverview?: string;
  }>;
  scenarios?: Array<{ id: string; name: string; description?: string }>;
}

interface ToolLearningProposal {
  id?: string;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  createdAt?: string;
  name?: string;
  description?: string;
  categories?: string[];
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  sampleUtterances?: string[];
  appId?: string;
  website?: string;
}

interface LearningProposalsFile {
  agents: AgentLearningProposal[];
  tools: ToolLearningProposal[];
  updatedAt?: string;
}

interface AgentMemoriesData {
  overall: {
    text: string | null;
    updatedAt: string | null;
    sizeBytes: number;
  } | null;
  apps: Record<string, EntityMemory[]>;
  websites: Record<string, EntityMemory[]>;
}

interface AgentMemoryDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  agentName?: string;
}

export const AgentMemoryDialog = memo(function AgentMemoryDialog({
  isOpen,
  onClose,
  agentId,
  agentName: _agentName,
}: AgentMemoryDialogProps) {
  const { t } = useTypedTranslation();
  const [activeTab, setActiveTab] = useState<AgentMemoryTab>('learnings');
  const [memories, setMemories] = useState<AgentMemoriesData | null>(null);
  const [facts, setFacts] = useState<AgentFact[]>([]);
  const [shortcuts, setShortcuts] = useState<AgentShortcut[]>([]);
  const [toolShortcuts, setToolShortcuts] = useState<ToolShortcut[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [learningProposals, setLearningProposals] = useState<LearningProposalsFile | null>(null);
  const [loadingProposals, setLoadingProposals] = useState(false);
  const [proposalsError, setProposalsError] = useState<string | null>(null);

  // For editing facts
  const [editingFactId, setEditingFactId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [newFactContent, setNewFactContent] = useState('');
  const [newFactCategory, setNewFactCategory] = useState('');

  // For editing shortcuts
  const [editingShortcutId, setEditingShortcutId] = useState<string | null>(null);
  const [shortcutPhrase, setShortcutPhrase] = useState('');
  const [shortcutToolId, setShortcutToolId] = useState('');
  const [shortcutToolName, setShortcutToolName] = useState('');
  const [shortcutParams, setShortcutParams] = useState('');
  const [shortcutDescription, setShortcutDescription] = useState('');
  const [newShortcutPhrase, setNewShortcutPhrase] = useState('');
  const [newShortcutToolId, setNewShortcutToolId] = useState('');
  const [newShortcutToolName, setNewShortcutToolName] = useState('');
  const [newShortcutParams, setNewShortcutParams] = useState('');
  const [newShortcutDescription, setNewShortcutDescription] = useState('');

  // For mishearings (STT corrections)
  const [sttCorrections, setSttCorrections] = useState<Record<string, string>>({});
  const [editingSttCorrections, setEditingSttCorrections] = useState<
    { misheard: string; corrected: string }[]
  >([]);
  const [newMisheard, setNewMisheard] = useState('');
  const [newCorrected, setNewCorrected] = useState('');

  // Pagination state
  const [factsPage, setFactsPage] = useState(1);
  const [shortcutsPage, setShortcutsPage] = useState(1);
  const [mishearingsPage, setMishearingsPage] = useState(1);

  // Creating mode state
  const [isCreatingFact, setIsCreatingFact] = useState(false);
  const [isCreatingShortcut, setIsCreatingShortcut] = useState(false);
  const [isCreatingMishearing, setIsCreatingMishearing] = useState(false);

  // Check if there are unsaved STT corrections
  const hasUnsavedSttChanges = useMemo(() => {
    const currentObj: Record<string, string> = {};
    for (const { misheard, corrected } of editingSttCorrections) {
      if (misheard.trim() && corrected.trim()) {
        currentObj[misheard.trim().toLowerCase()] = corrected.trim();
      }
    }
    return JSON.stringify(currentObj) !== JSON.stringify(sttCorrections);
  }, [editingSttCorrections, sttCorrections]);

  // For editing learnings
  const [editingOverall, setEditingOverall] = useState(false);
  const [overallEditText, setOverallEditText] = useState('');
  const [editingMemory, setEditingMemory] = useState<{
    type: 'app' | 'website';
    key: string; // appId or urlKey
    memoryId: string;
  } | null>(null);
  const [memoryEditContent, setMemoryEditContent] = useState('');

  // Fetch memories when dialog opens (use tools API)
  useEffect(() => {
    if (!isOpen || !agentId) return;

    const fetchMemories = async () => {
      setLoading(true);
      setError(null);
      try {
        const [agentResult, memoriesResult, appMemoriesResult, websiteMemoriesResult, toolResult] =
          await Promise.all([
            executeTool({
              toolName: 'p1_agent',
              args: { action: 'get', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch agent config',
            }),
            executeTool({
              toolName: 'p1_agent',
              args: { action: 'get_memories', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch agent memories',
            }),
            executeTool({
              toolName: 'p1_memory',
              args: { action: 'list', type: 'app', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch app memories',
            }),
            executeTool({
              toolName: 'p1_memory',
              args: { action: 'list', type: 'website', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch website memories',
            }),
            executeTool({
              toolName: 'p1_tool',
              args: { action: 'list' },
              x_aglit_ai_tool_reason: 'UI: Fetch tool catalog',
            }),
          ]);

        if (!agentResult.success || !agentResult.data) {
          throw new Error(agentResult.error || 'Failed to load agent config');
        }
        if (!memoriesResult.success || !memoriesResult.data) {
          throw new Error(memoriesResult.error || 'Failed to load memories');
        }
        if (!appMemoriesResult.success || !appMemoriesResult.data) {
          throw new Error(appMemoriesResult.error || 'Failed to load app memories');
        }
        if (!websiteMemoriesResult.success || !websiteMemoriesResult.data) {
          throw new Error(websiteMemoriesResult.error || 'Failed to load website memories');
        }
        if (!toolResult.success || !toolResult.data) {
          throw new Error(toolResult.error || 'Failed to load tool catalog');
        }

        const agentPayload = (agentResult.data as { agent?: Record<string, unknown> }).agent ?? {};
        const memoryPayload = memoriesResult.data as {
          memories?: {
            text?: string;
            updatedAt?: string;
            sizeBytes?: number;
            memoryEnabled?: boolean;
          };
        };
        const appPayload = appMemoriesResult.data as {
          memories?: Record<string, EntityMemory[]>;
        };
        const websitePayload = websiteMemoriesResult.data as {
          memories?: Record<string, EntityMemory[]>;
        };

        const toolCatalog = toolResult.data as {
          tools?: Array<{ id?: string; name?: string; displayName?: string }>;
        };
        const toolDisplayNameMap = new Map<string, string>();
        for (const tool of toolCatalog.tools ?? []) {
          const toolId = tool.id || tool.name || '';
          if (!toolId) continue;
          toolDisplayNameMap.set(toolId, tool.displayName || tool.name || toolId);
        }

        const toolContexts =
          (agentPayload as { toolIdToAgentSpecificToolContext?: Record<string, unknown> })
            .toolIdToAgentSpecificToolContext || {};
        const builtToolShortcuts: ToolShortcut[] = [];
        for (const [toolId, context] of Object.entries(toolContexts)) {
          if (!context || typeof context !== 'object') continue;
          const sampleUtterances = (context as any).sampleUtterances as
            | Array<
                | string
                | {
                    utterance?: string;
                    fixedInputs?: Record<string, unknown>;
                    spokenOverview?: string;
                  }
              >
            | undefined;
          if (!Array.isArray(sampleUtterances)) continue;
          const toolName = toolDisplayNameMap.get(toolId) || toolId;
          for (const utterance of sampleUtterances) {
            const utteranceText =
              typeof utterance === 'string' ? utterance : utterance?.utterance || '';
            if (!utteranceText) continue;
            const shortcut: ToolShortcut = {
              toolId,
              toolName,
              utterance: utteranceText,
            };
            if (typeof utterance === 'object') {
              if (utterance.fixedInputs) {
                shortcut.fixedInputs = utterance.fixedInputs;
              }
              if (utterance.spokenOverview) {
                shortcut.spokenOverview = utterance.spokenOverview;
              }
            }
            builtToolShortcuts.push(shortcut);
          }
        }

        setMemories({
          overall: memoryPayload.memories
            ? {
                text: memoryPayload.memories.text ?? null,
                updatedAt: memoryPayload.memories.updatedAt ?? null,
                sizeBytes: memoryPayload.memories.sizeBytes ?? 0,
              }
            : null,
          apps: appPayload.memories ?? {},
          websites: websitePayload.memories ?? {},
        });
        setFacts(((agentPayload as any).facts as AgentFact[]) ?? []);
        setShortcuts(((agentPayload as any).shortcuts as AgentShortcut[]) ?? []);
        setToolShortcuts(builtToolShortcuts);
        setMemoryEnabled(
          typeof memoryPayload.memories?.memoryEnabled === 'boolean'
            ? memoryPayload.memories.memoryEnabled
            : ((agentPayload as any).memoryEnabled ?? true)
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load memories');
      } finally {
        setLoading(false);
      }
    };

    const fetchSttCorrections = async () => {
      try {
        const response = await fetch(
          `${getApiUrl()}/system/voice/stt/corrections?agentId=${encodeURIComponent(agentId)}`
        );
        const data = await response.json();
        if (data.success && data.corrections) {
          setSttCorrections(data.corrections);
        }
      } catch (err) {
        console.error('Failed to load STT corrections:', err);
      }
    };

    void fetchMemories();
    void fetchSttCorrections();
  }, [isOpen, agentId, executeTool]);

  const fetchLearningProposals = useCallback(async () => {
    setLoadingProposals(true);
    setProposalsError(null);
    try {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'get_learning_proposals' },
        x_aglit_ai_tool_reason: 'UI: Fetch learning proposals',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load learning proposals');
      }
      const payload = result.data as { proposals?: LearningProposalsFile };
      const incoming = payload?.proposals;
      setLearningProposals(
        incoming
          ? {
              agents: Array.isArray(incoming.agents) ? incoming.agents : [],
              tools: Array.isArray(incoming.tools) ? incoming.tools : [],
              updatedAt: incoming.updatedAt,
            }
          : { agents: [], tools: [], updatedAt: undefined }
      );
    } catch (err) {
      setProposalsError(err instanceof Error ? err.message : 'Failed to load learning proposals');
    } finally {
      setLoadingProposals(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || activeTab !== 'proposals') return;
    if (learningProposals) return;
    void fetchLearningProposals();
  }, [isOpen, activeTab, learningProposals, fetchLearningProposals]);

  // Sync editing corrections when tab switches to mishearings
  useEffect(() => {
    if (activeTab === 'mishearings') {
      const correctionList = Object.entries(sttCorrections).map(([misheard, corrected]) => ({
        misheard,
        corrected,
      }));
      setEditingSttCorrections(correctionList);
    }
  }, [activeTab, sttCorrections]);

  const agentLearningProposals = useMemo(() => {
    const entries = learningProposals?.agents ?? [];
    return agentId ? entries.filter(entry => entry.agentId === agentId) : entries;
  }, [agentId, learningProposals?.agents]);

  const toolLearningProposals = useMemo(() => {
    const entries = learningProposals?.tools ?? [];
    return agentId ? entries.filter(entry => entry.agentId === agentId) : entries;
  }, [agentId, learningProposals?.tools]);

  // Save facts
  const handleSaveFacts = useCallback(
    async (updatedFacts: AgentFact[]) => {
      setSaving(true);
      setError(null);
      try {
        const result = await executeTool({
          toolName: 'p1_agent',
          args: {
            action: 'update',
            agentId,
            facts: updatedFacts,
          } as any,
          x_aglit_ai_tool_reason: 'UI: Update agent facts',
        });
        if (!result.success || !result.data) {
          throw new Error(result.error || 'Failed to save facts');
        }
        const payload = result.data as { config?: { facts?: AgentFact[] } };
        setFacts(payload.config?.facts || updatedFacts);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save facts');
      } finally {
        setSaving(false);
      }
    },
    [agentId, executeTool]
  );

  // Add new fact
  const handleAddFact = useCallback(() => {
    if (!newFactContent.trim()) return;
    const newFact: AgentFact = {
      id: crypto.randomUUID(),
      content: newFactContent.trim(),
      category: newFactCategory.trim() || undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updatedFacts = [...facts, newFact];
    setFacts(updatedFacts);
    setNewFactContent('');
    setNewFactCategory('');
    void handleSaveFacts(updatedFacts);
  }, [facts, newFactContent, newFactCategory, handleSaveFacts]);

  // Delete fact
  const handleDeleteFact = useCallback(
    (factId: string) => {
      const updatedFacts = facts.filter(f => f.id !== factId);
      setFacts(updatedFacts);
      void handleSaveFacts(updatedFacts);
    },
    [facts, handleSaveFacts]
  );

  // Start editing fact
  const handleStartEdit = useCallback((fact: AgentFact) => {
    setEditingFactId(fact.id);
    setEditContent(fact.content);
    setEditCategory(fact.category || '');
  }, []);

  // Save edited fact
  const handleSaveEdit = useCallback(() => {
    if (!editingFactId || !editContent.trim()) return;
    const updatedFacts = facts.map(f =>
      f.id === editingFactId
        ? {
            ...f,
            content: editContent.trim(),
            category: editCategory.trim() || undefined,
            updatedAt: new Date().toISOString(),
          }
        : f
    );
    setFacts(updatedFacts);
    setEditingFactId(null);
    setEditContent('');
    setEditCategory('');
    void handleSaveFacts(updatedFacts);
  }, [editingFactId, editContent, editCategory, facts, handleSaveFacts]);

  // Cancel editing
  const handleCancelEdit = useCallback(() => {
    setEditingFactId(null);
    setEditContent('');
    setEditCategory('');
  }, []);

  // --- Learnings editing handlers ---

  // Start editing overall memories
  const handleStartEditOverall = useCallback(() => {
    setEditingOverall(true);
    setOverallEditText(memories?.overall?.text || '');
  }, [memories?.overall?.text]);

  // Save overall memories
  const handleSaveOverall = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: {
          action: 'update_memories',
          agentId,
          memoryText: overallEditText,
        },
        x_aglit_ai_tool_reason: 'UI: Update agent memories',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update overall memories');
      }
      const payload = result.data as {
        memories?: { text?: string; updatedAt?: string; sizeBytes?: number };
      };
      setMemories(prev =>
        prev
          ? {
              ...prev,
              overall: payload.memories
                ? {
                    text: payload.memories.text ?? null,
                    updatedAt: payload.memories.updatedAt ?? null,
                    sizeBytes: payload.memories.sizeBytes ?? 0,
                  }
                : prev.overall,
            }
          : prev
      );
      setEditingOverall(false);
      setOverallEditText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update overall memories');
    } finally {
      setSaving(false);
    }
  }, [agentId, overallEditText, executeTool]);

  // Delete overall memories
  const handleDeleteOverall = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'clear_memories', agentId },
        x_aglit_ai_tool_reason: 'UI: Clear agent memories',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete overall memories');
      }
      setMemories(prev => (prev ? { ...prev, overall: null } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete overall memories');
    } finally {
      setSaving(false);
    }
  }, [agentId, executeTool]);

  // Cancel editing overall
  const handleCancelEditOverall = useCallback(() => {
    setEditingOverall(false);
    setOverallEditText('');
  }, []);

  // Start editing an app or website memory
  const handleStartEditMemory = useCallback(
    (type: 'app' | 'website', key: string, memory: EntityMemory) => {
      setEditingMemory({ type, key, memoryId: memory.id });
      setMemoryEditContent(memory.content);
    },
    []
  );

  // Save an edited memory
  const handleSaveMemory = useCallback(async () => {
    if (!editingMemory) return;
    setSaving(true);
    setError(null);
    try {
      const { type, key, memoryId } = editingMemory;
      const result = await executeTool({
        toolName: 'p1_memory',
        args: {
          action: 'update',
          type,
          agentId,
          entityId: key,
          memoryId,
          content: memoryEditContent,
        },
        x_aglit_ai_tool_reason: 'UI: Update memory',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update memory');
      }
      const payload = result.data as { memory?: EntityMemory };
      const updatedMemory = payload.memory ?? {
        id: memoryId,
        content: memoryEditContent,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Update local state
      setMemories(prev => {
        if (!prev) return prev;
        if (type === 'app') {
          const updatedApps = { ...prev.apps };
          if (updatedApps[key]) {
            updatedApps[key] = updatedApps[key].map(m => (m.id === memoryId ? updatedMemory : m));
          }
          return { ...prev, apps: updatedApps };
        } else {
          const updatedWebsites = { ...prev.websites };
          if (updatedWebsites[key]) {
            updatedWebsites[key] = updatedWebsites[key].map(m =>
              m.id === memoryId ? updatedMemory : m
            );
          }
          return { ...prev, websites: updatedWebsites };
        }
      });

      setEditingMemory(null);
      setMemoryEditContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update memory');
    } finally {
      setSaving(false);
    }
  }, [agentId, editingMemory, memoryEditContent, executeTool]);

  // Delete a memory
  const handleDeleteMemory = useCallback(
    async (type: 'app' | 'website', key: string, memoryId: string) => {
      setSaving(true);
      setError(null);
      try {
        const result = await executeTool({
          toolName: 'p1_memory',
          args: {
            action: 'delete',
            type,
            agentId,
            entityId: key,
            memoryId,
          },
          x_aglit_ai_tool_reason: 'UI: Delete memory',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to delete memory');
        }

        // Update local state
        setMemories(prev => {
          if (!prev) return prev;
          if (type === 'app') {
            const updatedApps = { ...prev.apps };
            if (updatedApps[key]) {
              updatedApps[key] = updatedApps[key].filter(m => m.id !== memoryId);
              if (updatedApps[key].length === 0) {
                delete updatedApps[key];
              }
            }
            return { ...prev, apps: updatedApps };
          } else {
            const updatedWebsites = { ...prev.websites };
            if (updatedWebsites[key]) {
              updatedWebsites[key] = updatedWebsites[key].filter(m => m.id !== memoryId);
              if (updatedWebsites[key].length === 0) {
                delete updatedWebsites[key];
              }
            }
            return { ...prev, websites: updatedWebsites };
          }
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to delete memory');
      } finally {
        setSaving(false);
      }
    },
    [agentId, executeTool]
  );

  // Cancel editing memory
  const handleCancelEditMemory = useCallback(() => {
    setEditingMemory(null);
    setMemoryEditContent('');
  }, []);

  // --- Shortcuts handlers ---

  // Save shortcuts
  const handleSaveShortcuts = useCallback(
    async (updatedShortcuts: AgentShortcut[]) => {
      setSaving(true);
      setError(null);
      try {
        const result = await executeTool({
          toolName: 'p1_agent',
          args: {
            action: 'update',
            agentId,
            shortcuts: updatedShortcuts,
          } as any,
          x_aglit_ai_tool_reason: 'UI: Update agent shortcuts',
        });
        if (!result.success || !result.data) {
          throw new Error(result.error || 'Failed to save shortcuts');
        }
        const payload = result.data as { config?: { shortcuts?: AgentShortcut[] } };
        setShortcuts(payload.config?.shortcuts || updatedShortcuts);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save shortcuts');
      } finally {
        setSaving(false);
      }
    },
    [agentId, executeTool]
  );

  // Add new shortcut
  const handleAddShortcut = useCallback(() => {
    if (!newShortcutPhrase.trim() || !newShortcutToolId.trim()) return;
    let parsedParams: Record<string, unknown> | undefined;
    if (newShortcutParams.trim()) {
      try {
        parsedParams = JSON.parse(newShortcutParams.trim());
      } catch {
        setError('Invalid JSON for parameters');
        return;
      }
    }
    const newShortcut: AgentShortcut = {
      id: crypto.randomUUID(),
      phrase: newShortcutPhrase.trim(),
      toolId: newShortcutToolId.trim(),
      toolName: newShortcutToolName.trim() || undefined,
      params: parsedParams,
      description: newShortcutDescription.trim() || undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updatedShortcuts = [...shortcuts, newShortcut];
    setShortcuts(updatedShortcuts);
    setNewShortcutPhrase('');
    setNewShortcutToolId('');
    setNewShortcutToolName('');
    setNewShortcutParams('');
    setNewShortcutDescription('');
    void handleSaveShortcuts(updatedShortcuts);
  }, [
    shortcuts,
    newShortcutPhrase,
    newShortcutToolId,
    newShortcutToolName,
    newShortcutParams,
    newShortcutDescription,
    handleSaveShortcuts,
  ]);

  // Delete shortcut
  const handleDeleteShortcut = useCallback(
    (shortcutId: string) => {
      const updatedShortcuts = shortcuts.filter(s => s.id !== shortcutId);
      setShortcuts(updatedShortcuts);
      void handleSaveShortcuts(updatedShortcuts);
    },
    [shortcuts, handleSaveShortcuts]
  );

  // Start editing shortcut
  const handleStartEditShortcut = useCallback((shortcut: AgentShortcut) => {
    setEditingShortcutId(shortcut.id);
    setShortcutPhrase(shortcut.phrase);
    setShortcutToolId(shortcut.toolId);
    setShortcutToolName(shortcut.toolName || '');
    setShortcutParams(shortcut.params ? JSON.stringify(shortcut.params, null, 2) : '');
    setShortcutDescription(shortcut.description || '');
  }, []);

  // Save edited shortcut
  const handleSaveEditShortcut = useCallback(() => {
    if (!editingShortcutId || !shortcutPhrase.trim() || !shortcutToolId.trim()) return;
    let parsedParams: Record<string, unknown> | undefined;
    if (shortcutParams.trim()) {
      try {
        parsedParams = JSON.parse(shortcutParams.trim());
      } catch {
        setError('Invalid JSON for parameters');
        return;
      }
    }
    const updatedShortcuts = shortcuts.map(s =>
      s.id === editingShortcutId
        ? {
            ...s,
            phrase: shortcutPhrase.trim(),
            toolId: shortcutToolId.trim(),
            toolName: shortcutToolName.trim() || undefined,
            params: parsedParams,
            description: shortcutDescription.trim() || undefined,
            updatedAt: new Date().toISOString(),
          }
        : s
    );
    setShortcuts(updatedShortcuts);
    setEditingShortcutId(null);
    setShortcutPhrase('');
    setShortcutToolId('');
    setShortcutToolName('');
    setShortcutParams('');
    setShortcutDescription('');
    void handleSaveShortcuts(updatedShortcuts);
  }, [
    editingShortcutId,
    shortcutPhrase,
    shortcutToolId,
    shortcutToolName,
    shortcutParams,
    shortcutDescription,
    shortcuts,
    handleSaveShortcuts,
  ]);

  // Cancel editing shortcut
  const handleCancelEditShortcut = useCallback(() => {
    setEditingShortcutId(null);
    setShortcutPhrase('');
    setShortcutToolId('');
    setShortcutToolName('');
    setShortcutParams('');
    setShortcutDescription('');
  }, []);

  // --- Mishearings (STT corrections) handlers ---

  const handleAddSttCorrection = useCallback(() => {
    if (!newMisheard.trim() || !newCorrected.trim()) return;
    setEditingSttCorrections(prev => [
      ...prev,
      { misheard: newMisheard.trim().toLowerCase(), corrected: newCorrected.trim() },
    ]);
    setNewMisheard('');
    setNewCorrected('');
  }, [newMisheard, newCorrected]);

  const handleRemoveSttCorrection = useCallback((index: number) => {
    setEditingSttCorrections(prev => prev.filter((_, i) => i !== index));
  }, []);

  const handleUpdateSttCorrection = useCallback(
    (index: number, field: 'misheard' | 'corrected', value: string) => {
      setEditingSttCorrections(prev =>
        prev.map((c, i) => (i === index ? { ...c, [field]: value } : c))
      );
    },
    []
  );

  const handleSaveSttCorrections = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      // Convert array back to object
      const correctionsObj: Record<string, string> = {};
      for (const { misheard, corrected } of editingSttCorrections) {
        if (misheard.trim() && corrected.trim()) {
          correctionsObj[misheard.trim().toLowerCase()] = corrected.trim();
        }
      }

      await fetch(`${getApiUrl()}/system/voice/stt/corrections`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId,
          corrections: correctionsObj,
        }),
      });

      setSttCorrections(correctionsObj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save speech corrections');
    } finally {
      setSaving(false);
    }
  }, [agentId, editingSttCorrections]);

  const tabs: { id: AgentMemoryTab; label: string; icon: React.ReactNode }[] = [
    { id: 'learnings', label: 'Learnings', icon: <Lightbulb className="h-3.5 w-3.5" /> },
    { id: 'proposals', label: 'Proposals', icon: <Sparkles className="h-3.5 w-3.5" /> },
    { id: 'facts', label: 'Facts', icon: <Pin className="h-3.5 w-3.5" /> },
    { id: 'shortcuts', label: 'Shortcuts', icon: <Zap className="h-3.5 w-3.5" /> },
    {
      id: 'mishearings',
      label: 'Mishearings',
      icon: <MessageSquareText className="h-3.5 w-3.5" />,
    },
  ];

  const customHeader = (
    <div className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 bg-slate-800/60 border-b border-slate-700/40 flex-shrink-0">
      <div className="flex items-center gap-2">
        <Brain className="h-4 w-4 text-sky-400" />
        <h2 className="text-[11px] sm:text-xs font-semibold text-slate-200">Memory</h2>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors"
        aria-label={t('dialogs.closeDialog')}
      >
        <X size={14} />
      </button>
    </div>
  );

  const renderLearningsTab = () => {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-8 text-slate-400 text-xs">
          Loading memories...
        </div>
      );
    }

    if (!memoryEnabled) {
      return (
        <div className="text-center py-8 text-slate-400 text-xs">
          Memory is disabled for this agent. Enable it in agent settings.
        </div>
      );
    }

    const hasOverallMemory = memories?.overall?.text;
    const hasAppMemories = Object.keys(memories?.apps || {}).length > 0;
    const hasWebsiteMemories = Object.keys(memories?.websites || {}).length > 0;
    const hasNoMemories = !hasOverallMemory && !hasAppMemories && !hasWebsiteMemories;

    if (hasNoMemories) {
      return (
        <div className="text-center py-8 text-slate-400 text-xs">
          No learnings yet. The agent will learn from your interactions over time.
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {/* Overall Memories */}
        {hasOverallMemory && (
          <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800/50 bg-slate-800/30 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide">
                General Learnings
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleStartEditOverall}
                  disabled={saving}
                  className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-50"
                  title="Edit"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={handleDeleteOverall}
                  disabled={saving}
                  className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
                  title="Delete"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="px-3 py-2">
              {editingOverall ? (
                <div className="space-y-2">
                  <textarea
                    value={overallEditText}
                    onChange={e => setOverallEditText(e.target.value)}
                    rows={4}
                    className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                  />
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      type="button"
                      onClick={handleCancelEditOverall}
                      className="rounded-md border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveOverall}
                      disabled={saving}
                      className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-xs text-slate-300 whitespace-pre-wrap">
                    {memories?.overall?.text}
                  </p>
                  {memories?.overall?.updatedAt && (
                    <p className="mt-2 text-[10px] text-slate-500">
                      Last updated: {new Date(memories.overall.updatedAt).toLocaleDateString()}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* App Memories */}
        {hasAppMemories && (
          <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800/50 bg-slate-800/30">
              <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide">
                App Learnings
              </span>
            </div>
            <div className="divide-y divide-slate-800/50">
              {Object.entries(memories?.apps || {}).map(([appId, appMemories]) => (
                <div key={appId} className="px-3 py-2">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-sky-500/20 text-sky-300">
                      {appId}
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {appMemories.map(memory => {
                      const isEditing =
                        editingMemory?.type === 'app' &&
                        editingMemory.key === appId &&
                        editingMemory.memoryId === memory.id;
                      return (
                        <li
                          key={memory.id}
                          className="rounded-md border border-slate-800/50 bg-slate-950/40 p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                              />
                              <div className="flex items-center gap-2 justify-end">
                                <button
                                  type="button"
                                  onClick={handleCancelEditMemory}
                                  className="rounded-md border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-300 transition hover:bg-slate-800"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={handleSaveMemory}
                                  disabled={saving || !memoryEditContent.trim()}
                                  className="rounded-md bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs text-slate-300 flex-1">{memory.content}</p>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditMemory('app', appId, memory)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-50"
                                  title="Edit"
                                >
                                  <Pencil className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMemory('app', appId, memory.id)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
                                  title="Delete"
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Website Memories */}
        {hasWebsiteMemories && (
          <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800/50 bg-slate-800/30">
              <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide">
                Website Learnings
              </span>
            </div>
            <div className="divide-y divide-slate-800/50">
              {Object.entries(memories?.websites || {}).map(([urlKey, websiteMemories]) => (
                <div key={urlKey} className="px-3 py-2">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/20 text-emerald-300">
                      {urlKey}
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {websiteMemories.map(memory => {
                      const isEditing =
                        editingMemory?.type === 'website' &&
                        editingMemory.key === urlKey &&
                        editingMemory.memoryId === memory.id;
                      return (
                        <li
                          key={memory.id}
                          className="rounded-md border border-slate-800/50 bg-slate-950/40 p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                              />
                              <div className="flex items-center gap-2 justify-end">
                                <button
                                  type="button"
                                  onClick={handleCancelEditMemory}
                                  className="rounded-md border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-300 transition hover:bg-slate-800"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={handleSaveMemory}
                                  disabled={saving || !memoryEditContent.trim()}
                                  className="rounded-md bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs text-slate-300 flex-1">{memory.content}</p>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditMemory('website', urlKey, memory)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-50"
                                  title="Edit"
                                >
                                  <Pencil className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMemory('website', urlKey, memory.id)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
                                  title="Delete"
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderProposalsTab = () => {
    const updatedAtLabel = learningProposals?.updatedAt
      ? formatTimestamp(learningProposals.updatedAt)
      : null;
    const hasAny = agentLearningProposals.length > 0 || toolLearningProposals.length > 0;

    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>{updatedAtLabel ? `Updated ${updatedAtLabel}` : 'No proposals yet.'}</span>
          <button
            type="button"
            onClick={fetchLearningProposals}
            disabled={loadingProposals}
            className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-0.5 text-[10px] text-slate-200 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
          >
            {loadingProposals ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        {loadingProposals && !learningProposals && (
          <div className="text-center py-6 text-slate-400 text-xs">Loading proposals...</div>
        )}

        {proposalsError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {proposalsError}
          </div>
        )}

        {!loadingProposals && !proposalsError && !hasAny && (
          <div className="text-center py-6 text-slate-400 text-xs">
            No learning proposals yet. The agent will surface suggestions after sessions.
          </div>
        )}

        {agentLearningProposals.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
              Suggested learnings
            </div>
            {agentLearningProposals.map((proposal, index) => (
              <div
                key={proposal.id ?? `${proposal.sessionId ?? 'session'}-${index}`}
                className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3 text-xs text-slate-200"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                  <span>{proposal.sessionId ? `Session ${proposal.sessionId}` : 'Session'}</span>
                  <span>{formatTimestamp(proposal.createdAt)}</span>
                </div>
                {proposal.summary ? (
                  <p className="mt-2 text-xs text-slate-100">{proposal.summary}</p>
                ) : null}
                {proposal.memory ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Learning
                    </p>
                    <p className="mt-1 text-xs text-slate-200">{proposal.memory}</p>
                  </div>
                ) : null}
                {proposal.examplePhrases?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Example phrases
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-slate-200">
                      {proposal.examplePhrases.map((phrase, phraseIndex) => (
                        <li key={`${phrase.phrase}-${phraseIndex}`}>"{phrase.phrase}"</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {proposal.introductionPhrases?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Introduction phrases
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-slate-200">
                      {proposal.introductionPhrases.map((phrase, phraseIndex) => (
                        <li key={`${phrase}-${phraseIndex}`}>{phrase}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {proposal.shortcuts?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Shortcuts
                    </p>
                    <ul className="mt-1 space-y-2 text-xs text-slate-200">
                      {proposal.shortcuts.map((shortcut, shortcutIndex) => (
                        <li key={`${shortcut.toolId}-${shortcutIndex}`}>
                          <span className="font-semibold text-slate-100">{shortcut.toolId}</span>
                          <div className="mt-1 text-[11px] text-slate-300">
                            {shortcut.utterances.join(' · ')}
                          </div>
                          {shortcut.spokenOverview ? (
                            <div className="mt-1 text-[11px] text-slate-400">
                              {shortcut.spokenOverview}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {proposal.scenarios?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Scenarios
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-slate-200">
                      {proposal.scenarios.map(scenario => (
                        <li key={scenario.id}>
                          <span className="font-semibold text-slate-100">{scenario.name}</span>
                          {scenario.description ? (
                            <span className="text-slate-400"> · {scenario.description}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {toolLearningProposals.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
              Tool proposals
            </div>
            {toolLearningProposals.map((proposal, index) => (
              <div
                key={proposal.id ?? `${proposal.name ?? 'tool'}-${index}`}
                className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3 text-xs text-slate-200"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                  <span>{proposal.name || 'Untitled tool'}</span>
                  <span>{formatTimestamp(proposal.createdAt)}</span>
                </div>
                {proposal.description ? (
                  <p className="mt-2 text-xs text-slate-100">{proposal.description}</p>
                ) : null}
                {proposal.categories?.length ? (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {proposal.categories.map(category => (
                      <span
                        key={category}
                        className="rounded-full border border-slate-700/60 bg-slate-800/60 px-2 py-0.5 text-[10px] text-slate-300"
                      >
                        {category}
                      </span>
                    ))}
                  </div>
                ) : null}
                {proposal.sampleUtterances?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Sample utterances
                    </p>
                    <div className="mt-1 text-[11px] text-slate-300">
                      {proposal.sampleUtterances.join(' · ')}
                    </div>
                  </div>
                ) : null}
                {proposal.appId || proposal.website ? (
                  <div className="mt-2 text-[11px] text-slate-400">
                    {proposal.appId ? `App: ${proposal.appId}` : null}
                    {proposal.appId && proposal.website ? ' · ' : null}
                    {proposal.website ? `Site: ${proposal.website}` : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderFactsTab = () => {
    const totalPages = Math.ceil(facts.length / ITEMS_PER_PAGE);
    const paginatedFacts = facts.slice(
      (factsPage - 1) * ITEMS_PER_PAGE,
      factsPage * ITEMS_PER_PAGE
    );

    const handleCreateFact = () => {
      setIsCreatingFact(true);
      setNewFactContent('');
      setNewFactCategory('');
    };

    const handleCancelCreateFact = () => {
      setIsCreatingFact(false);
      setNewFactContent('');
      setNewFactCategory('');
    };

    const handleSubmitFact = () => {
      handleAddFact();
      setIsCreatingFact(false);
    };

    return (
      <div className="space-y-2">
        <TabHeader
          description="Facts the agent will always remember."
          onCreateClick={handleCreateFact}
          createLabel="Add"
        />

        {/* Create form */}
        {isCreatingFact && (
          <div className="border-b border-slate-700/50 pb-2 mb-1 space-y-1.5">
            <input
              type="text"
              value={newFactContent}
              onChange={e => setNewFactContent(e.target.value)}
              placeholder="e.g., My dog's name is Max"
              className="w-full rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              autoFocus
            />
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newFactCategory}
                onChange={e => setNewFactCategory(e.target.value)}
                placeholder="Category (optional)"
                className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCancelCreateFact}
                className="px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitFact}
                disabled={!newFactContent.trim() || saving}
                className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* Facts list */}
        {facts.length === 0 ? (
          <div className="text-center py-4 text-slate-500 text-[11px]">No facts yet.</div>
        ) : (
          <>
            <div className="space-y-1">
              {paginatedFacts.map(fact => (
                <div
                  key={fact.id}
                  className="group flex items-start gap-2 py-1 px-1.5 rounded hover:bg-slate-800/40"
                >
                  {editingFactId === fact.id ? (
                    <div className="flex-1 space-y-1.5">
                      <input
                        type="text"
                        value={editContent}
                        onChange={e => setEditContent(e.target.value)}
                        className="w-full rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 focus:border-sky-500/50 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editCategory}
                          onChange={e => setEditCategory(e.target.value)}
                          placeholder="Category"
                          className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleCancelEdit}
                          className="px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveEdit}
                          disabled={!editContent.trim() || saving}
                          className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] text-slate-200">{fact.content}</p>
                        {fact.category && (
                          <span className="inline-block mt-0.5 px-1 py-0.5 rounded text-[9px] bg-sky-500/20 text-sky-300">
                            {fact.category}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(fact)}
                          className="p-0.5 text-slate-400 hover:text-slate-200"
                          title="Edit"
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFact(fact.id)}
                          disabled={saving}
                          className="p-0.5 text-slate-400 hover:text-rose-400 disabled:opacity-50"
                          title="Delete"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
            <Pagination
              currentPage={factsPage}
              totalPages={totalPages}
              onPageChange={setFactsPage}
            />
          </>
        )}
      </div>
    );
  };

  const renderShortcutsTab = () => {
    const allShortcuts = [...shortcuts];
    const totalPages = Math.ceil(allShortcuts.length / ITEMS_PER_PAGE);
    const paginatedShortcuts = allShortcuts.slice(
      (shortcutsPage - 1) * ITEMS_PER_PAGE,
      shortcutsPage * ITEMS_PER_PAGE
    );

    const handleCreateShortcut = () => {
      setIsCreatingShortcut(true);
      setNewShortcutPhrase('');
      setNewShortcutToolId('');
      setNewShortcutToolName('');
      setNewShortcutParams('');
      setNewShortcutDescription('');
    };

    const handleCancelCreateShortcut = () => {
      setIsCreatingShortcut(false);
    };

    const handleSubmitShortcut = () => {
      handleAddShortcut();
      setIsCreatingShortcut(false);
    };

    return (
      <div className="space-y-2">
        <TabHeader
          description="Map phrases to tools."
          onCreateClick={handleCreateShortcut}
          createLabel="Add"
        />

        {/* Create form */}
        {isCreatingShortcut && (
          <div className="border-b border-slate-700/50 pb-2 mb-1 space-y-1.5">
            <input
              type="text"
              value={newShortcutPhrase}
              onChange={e => setNewShortcutPhrase(e.target.value)}
              placeholder="Trigger phrase"
              className="w-full rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              autoFocus
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newShortcutToolId}
                onChange={e => setNewShortcutToolId(e.target.value)}
                placeholder="Tool ID"
                className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              />
              <input
                type="text"
                value={newShortcutToolName}
                onChange={e => setNewShortcutToolName(e.target.value)}
                placeholder="Name (opt)"
                className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newShortcutParams}
                onChange={e => setNewShortcutParams(e.target.value)}
                placeholder="JSON params (opt)"
                className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none font-mono"
              />
              <button
                type="button"
                onClick={handleCancelCreateShortcut}
                className="px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitShortcut}
                disabled={!newShortcutPhrase.trim() || !newShortcutToolId.trim() || saving}
                className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* Shortcuts list */}
        {shortcuts.length === 0 && toolShortcuts.length === 0 ? (
          <div className="text-center py-4 text-slate-500 text-[11px]">No shortcuts yet.</div>
        ) : (
          <>
            {paginatedShortcuts.length > 0 && (
              <div className="space-y-1">
                {paginatedShortcuts.map(shortcut => (
                  <div
                    key={shortcut.id}
                    className="group flex items-center gap-2 py-1 px-1.5 rounded hover:bg-slate-800/40"
                  >
                    {editingShortcutId === shortcut.id ? (
                      <div className="flex-1 space-y-1.5">
                        <input
                          type="text"
                          value={shortcutPhrase}
                          onChange={e => setShortcutPhrase(e.target.value)}
                          placeholder="Phrase"
                          className="w-full rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 focus:border-sky-500/50 focus:outline-none"
                        />
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={shortcutToolId}
                            onChange={e => setShortcutToolId(e.target.value)}
                            placeholder="Tool ID"
                            className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 focus:border-sky-500/50 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={shortcutParams}
                            onChange={e => setShortcutParams(e.target.value)}
                            placeholder="JSON params"
                            className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 font-mono focus:border-sky-500/50 focus:outline-none"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 justify-end">
                          <button
                            type="button"
                            onClick={handleCancelEditShortcut}
                            className="px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveEditShortcut}
                            disabled={!shortcutPhrase.trim() || !shortcutToolId.trim() || saving}
                            className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] text-slate-200">"{shortcut.phrase}"</span>
                          <span className="text-[9px] text-slate-500">→</span>
                          <span className="px-1 py-0.5 rounded text-[9px] bg-amber-500/20 text-amber-300 font-mono">
                            {shortcut.toolName || shortcut.toolId}
                          </span>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => handleStartEditShortcut(shortcut)}
                            className="p-0.5 text-slate-400 hover:text-slate-200"
                            title="Edit"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteShortcut(shortcut.id)}
                            disabled={saving}
                            className="p-0.5 text-slate-400 hover:text-rose-400 disabled:opacity-50"
                            title="Delete"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
            <Pagination
              currentPage={shortcutsPage}
              totalPages={totalPages}
              onPageChange={setShortcutsPage}
            />

            {/* Tool shortcuts - compact */}
            {toolShortcuts.length > 0 && (
              <div className="pt-2 border-t border-slate-800/40">
                <p className="text-[9px] text-slate-500 uppercase tracking-wide mb-1">
                  Built-in ({toolShortcuts.length})
                </p>
                <div className="space-y-0.5">
                  {toolShortcuts.slice(0, 2).map((ts, i) => (
                    <div
                      key={`${ts.toolId}-${i}`}
                      className="flex items-center gap-1.5 text-[10px] text-slate-400"
                    >
                      <span>"{ts.utterance}"</span>
                      <span className="text-slate-600">→</span>
                      <span className="text-emerald-400">{ts.toolName}</span>
                    </div>
                  ))}
                  {toolShortcuts.length > 2 && (
                    <p className="text-[9px] text-slate-500">+{toolShortcuts.length - 2} more</p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const renderMishearingsTab = () => {
    const totalPages = Math.ceil(editingSttCorrections.length / ITEMS_PER_PAGE);
    const paginatedCorrections = editingSttCorrections.slice(
      (mishearingsPage - 1) * ITEMS_PER_PAGE,
      mishearingsPage * ITEMS_PER_PAGE
    );

    const handleCreateMishearing = () => {
      setIsCreatingMishearing(true);
      setNewMisheard('');
      setNewCorrected('');
    };
    const handleCancelCreateMishearing = () => {
      setIsCreatingMishearing(false);
    };
    const handleSubmitMishearing = () => {
      handleAddSttCorrection();
      setIsCreatingMishearing(false);
    };

    return (
      <div className="space-y-2">
        <TabHeader
          description="Fix misheard words in speech recognition."
          onCreateClick={handleCreateMishearing}
          createLabel="Add"
        />

        {/* Create form */}
        {isCreatingMishearing && (
          <div className="border-b border-slate-700/50 pb-2 mb-1 flex items-center gap-1.5">
            <input
              type="text"
              value={newMisheard}
              onChange={e => setNewMisheard(e.target.value)}
              placeholder="Misheard"
              className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              autoFocus
              onKeyDown={e => e.key === 'Enter' && handleSubmitMishearing()}
            />
            <span className="text-slate-500 text-[10px]">→</span>
            <input
              type="text"
              value={newCorrected}
              onChange={e => setNewCorrected(e.target.value)}
              placeholder="Correct"
              className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
              onKeyDown={e => e.key === 'Enter' && handleSubmitMishearing()}
            />
            <button
              type="button"
              onClick={handleCancelCreateMishearing}
              className="px-2 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmitMishearing}
              disabled={!newMisheard.trim() || !newCorrected.trim()}
              className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}

        {/* Corrections list */}
        {editingSttCorrections.length === 0 ? (
          <div className="text-center py-4 text-slate-500 text-[11px]">No corrections yet.</div>
        ) : (
          <>
            <div className="space-y-1">
              {paginatedCorrections.map((correction, index) => {
                const actualIndex = (mishearingsPage - 1) * ITEMS_PER_PAGE + index;
                return (
                  <div
                    key={actualIndex}
                    className="group flex items-center gap-1.5 py-1 px-1.5 rounded hover:bg-slate-800/40"
                  >
                    <input
                      type="text"
                      value={correction.misheard}
                      onChange={e =>
                        handleUpdateSttCorrection(actualIndex, 'misheard', e.target.value)
                      }
                      placeholder="Misheard"
                      className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-0.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <span className="text-slate-500 text-[10px]">→</span>
                    <input
                      type="text"
                      value={correction.corrected}
                      onChange={e =>
                        handleUpdateSttCorrection(actualIndex, 'corrected', e.target.value)
                      }
                      placeholder="Correct"
                      className="flex-1 rounded border border-slate-700/70 bg-slate-900/60 px-2 py-0.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveSttCorrection(actualIndex)}
                      className="p-0.5 text-slate-400 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Remove"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
            <Pagination
              currentPage={mishearingsPage}
              totalPages={totalPages}
              onPageChange={setMishearingsPage}
            />
          </>
        )}

        {/* Save button */}
        {hasUnsavedSttChanges && (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleSaveSttCorrections}
              disabled={saving}
              className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      headerContent={customHeader}
      maxWidth="4xl"
      zIndex={100015}
      showCloseButton={false}
      variant="floating-window"
      overlayClassName="pointer-events-none"
      contentClassName="pointer-events-auto px-2 sm:px-3 py-2 sm:py-3"
    >
      <div className="space-y-2 text-xs sm:text-sm">
        {/* Tabs */}
        <div className="overflow-x-auto -mx-3 sm:-mx-6 px-3 sm:px-6">
          <div className="flex border-b border-slate-700 min-w-max">
            {tabs.map(tab => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors border-b-2 whitespace-nowrap ${
                    isActive
                      ? 'text-sky-400 border-sky-400'
                      : 'text-slate-400 border-transparent hover:text-slate-200 hover:border-slate-600'
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Tab content */}
        <div className="max-h-[320px] overflow-y-auto">
          {activeTab === 'learnings' && renderLearningsTab()}
          {activeTab === 'proposals' && renderProposalsTab()}
          {activeTab === 'facts' && renderFactsTab()}
          {activeTab === 'shortcuts' && renderShortcutsTab()}
          {activeTab === 'mishearings' && renderMishearingsTab()}
        </div>
      </div>
    </Dialog>
  );
});
