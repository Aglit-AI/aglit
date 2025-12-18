import { useCallback, useMemo, useState } from 'react';

import { EntityMemory } from '@aglit-ai/types';
import { Edit2, Globe, Package, Plus, RefreshCcw, Save, Trash2 } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { ConfirmDialog } from '../../../../components/Dialog';
import {
  useAppMemories,
  useCreateAppMemory,
  useCreateWebsiteMemory,
  useDeleteAppMemory,
  useDeleteWebsiteMemory,
  useUpdateAppMemory,
  useUpdateWebsiteMemory,
  useWebsiteMemories,
} from '../../../../hooks/useMemories';
import { useToast } from '../../../../hooks/useToast';
import { Agent } from '../../../../stores/agentStore';

interface MemoriesTabProps {
  item: Agent;
  memoryEnabled: boolean;
  onMemoryEnabledChange: (value: boolean) => void;
  // Agent-level memories
  agentMemoriesText: string;
  onAgentMemoriesTextChange: (text: string) => void;
  agentMemoriesLoading: boolean;
  agentMemoriesSaving: boolean;
  agentMemoriesUpdatedAt: string | null;
  agentMemoriesSize: number;
  agentMemoriesByteLimit: number | null;
  onSaveAgentMemories: () => void;
  onDeleteAgentMemories: () => void;
  agentMemoriesDeleting: boolean;
  agentMemoriesError: string | null;
}

// =============================================================================
// Memory Card Component
// =============================================================================

interface MemoryCardProps {
  entityId: string;
  entityType: 'app' | 'website';
  memories: EntityMemory[];
  agentId: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
}

function MemoryCard({
  entityId,
  entityType,
  memories,
  agentId,
  isExpanded,
  onToggleExpand,
}: MemoryCardProps) {
  const toast = useToast();
  const [isCreating, setIsCreating] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [memoryToDelete, setMemoryToDelete] = useState<string | null>(null);

  const createAppMemory = useCreateAppMemory();
  const updateAppMemory = useUpdateAppMemory();
  const deleteAppMemory = useDeleteAppMemory();
  const createWebsiteMemory = useCreateWebsiteMemory();
  const updateWebsiteMemory = useUpdateWebsiteMemory();
  const deleteWebsiteMemory = useDeleteWebsiteMemory();

  const handleCreate = useCallback(async () => {
    if (!newContent.trim()) return;
    try {
      if (entityType === 'app') {
        await createAppMemory.mutateAsync({ agentId, appId: entityId, content: newContent.trim() });
      } else {
        await createWebsiteMemory.mutateAsync({
          agentId,
          domain: entityId,
          content: newContent.trim(),
        });
      }
      setNewContent('');
      setIsCreating(false);
      toast.success('Memory created');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to create memory');
    }
  }, [agentId, entityId, entityType, newContent, createAppMemory, createWebsiteMemory, toast]);

  const handleUpdate = useCallback(
    async (memoryId: string) => {
      if (!editingContent.trim()) return;
      try {
        if (entityType === 'app') {
          await updateAppMemory.mutateAsync({
            agentId,
            appId: entityId,
            memoryId,
            content: editingContent.trim(),
          });
        } else {
          await updateWebsiteMemory.mutateAsync({
            agentId,
            domain: entityId,
            memoryId,
            content: editingContent.trim(),
          });
        }
        setEditingId(null);
        setEditingContent('');
        toast.success('Memory updated');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to update memory');
      }
    },
    [agentId, entityId, entityType, editingContent, updateAppMemory, updateWebsiteMemory, toast]
  );

  const handleDelete = useCallback(async () => {
    if (!memoryToDelete) return;
    try {
      if (entityType === 'app') {
        await deleteAppMemory.mutateAsync({ agentId, appId: entityId, memoryId: memoryToDelete });
      } else {
        await deleteWebsiteMemory.mutateAsync({
          agentId,
          domain: entityId,
          memoryId: memoryToDelete,
        });
      }
      setMemoryToDelete(null);
      toast.success('Memory deleted');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete memory');
    }
  }, [agentId, entityId, entityType, memoryToDelete, deleteAppMemory, deleteWebsiteMemory, toast]);

  const Icon = entityType === 'app' ? Package : Globe;
  const isPending =
    createAppMemory.isPending ||
    updateAppMemory.isPending ||
    createWebsiteMemory.isPending ||
    updateWebsiteMemory.isPending;

  return (
    <>
      <div className="rounded-xl border border-slate-700/60 bg-slate-900/50 overflow-hidden">
        {/* Card header - clickable to expand */}
        <button
          type="button"
          onClick={onToggleExpand}
          className="w-full flex items-center justify-between p-4 hover:bg-slate-800/30 transition-colors text-left"
        >
          <div className="flex items-center gap-3">
            <Icon size={18} className="text-slate-400" />
            <div>
              <p className="text-sm font-medium text-slate-200">{entityId}</p>
              <p className="text-xs text-slate-500">
                {memories.length} {memories.length === 1 ? 'memory' : 'memories'}
              </p>
            </div>
          </div>
          <span className="text-xs text-slate-500">{isExpanded ? '▼' : '▶'}</span>
        </button>

        {/* Expanded content */}
        {isExpanded && (
          <div className="border-t border-slate-700/60 p-4 space-y-3">
            {/* Add memory button */}
            {!isCreating && (
              <button
                type="button"
                onClick={() => setIsCreating(true)}
                className="inline-flex items-center gap-2 text-xs text-sky-400 hover:text-sky-300 transition-colors"
              >
                <Plus size={14} /> Add Memory
              </button>
            )}

            {/* New memory form */}
            {isCreating && (
              <div className="p-3 border border-slate-700/60 rounded-lg bg-slate-950/50 space-y-2">
                <textarea
                  value={newContent}
                  onChange={e => setNewContent(e.target.value)}
                  placeholder="Enter memory content..."
                  className="w-full p-2 text-sm border border-slate-700/60 rounded-lg min-h-[80px] resize-none bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-400/50"
                  autoFocus
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreating(false);
                      setNewContent('');
                    }}
                    className="px-2 py-1 text-xs border border-slate-700/60 rounded text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleCreate}
                    disabled={!newContent.trim() || isPending}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                  >
                    <Save size={12} /> Save
                  </button>
                </div>
              </div>
            )}

            {/* Existing memories */}
            {memories.length === 0 && !isCreating ? (
              <p className="text-xs text-slate-500 text-center py-2">No memories yet</p>
            ) : (
              <div className="space-y-2">
                {memories.map(memory => (
                  <div
                    key={memory.id}
                    className="p-3 border border-slate-700/40 rounded-lg bg-slate-950/30"
                  >
                    {editingId === memory.id ? (
                      <div className="space-y-2">
                        <textarea
                          value={editingContent}
                          onChange={e => setEditingContent(e.target.value)}
                          className="w-full p-2 text-sm border border-slate-700/60 rounded-lg min-h-[80px] resize-none bg-slate-950 text-slate-200 focus:outline-none focus:border-sky-400/50"
                          autoFocus
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditingContent('');
                            }}
                            className="px-2 py-1 text-xs border border-slate-700/60 rounded text-slate-300 hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdate(memory.id)}
                            disabled={!editingContent.trim() || isPending}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                          >
                            <Save size={12} /> Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-sm text-slate-300 whitespace-pre-wrap">
                          {memory.content}
                        </p>
                        <div className="flex items-center justify-between mt-2 text-xs text-slate-500">
                          <span>Updated {new Date(memory.updatedAt).toLocaleDateString()}</span>
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(memory.id);
                                setEditingContent(memory.content);
                              }}
                              className="p-1 hover:bg-slate-800 rounded transition-colors"
                              title="Edit"
                            >
                              <Edit2 size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setMemoryToDelete(memory.id)}
                              className="p-1 hover:bg-red-500/20 hover:text-red-400 rounded transition-colors"
                              title="Delete"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={!!memoryToDelete}
        onClose={() => setMemoryToDelete(null)}
        onConfirm={handleDelete}
        title="Delete Memory"
        message="Are you sure you want to delete this memory? This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
      />
    </>
  );
}

// =============================================================================
// Main Component
// =============================================================================

export function MemoriesTab({
  item,
  memoryEnabled,
  onMemoryEnabledChange,
  agentMemoriesText,
  onAgentMemoriesTextChange,
  agentMemoriesLoading,
  agentMemoriesSaving,
  agentMemoriesUpdatedAt,
  agentMemoriesSize,
  agentMemoriesByteLimit,
  onSaveAgentMemories,
  onDeleteAgentMemories,
  agentMemoriesDeleting,
  agentMemoriesError,
}: MemoriesTabProps) {
  const agentId = item.id;

  // App and website memories
  const {
    data: appMemoriesData,
    isLoading: isLoadingApps,
    refetch: refetchApps,
  } = useAppMemories(agentId);
  const {
    data: websiteMemoriesData,
    isLoading: isLoadingWebsites,
    refetch: refetchWebsites,
  } = useWebsiteMemories(agentId);

  // Expanded cards state
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());

  const toggleCard = useCallback((cardId: string) => {
    setExpandedCards(prev => {
      const next = new Set(prev);
      if (next.has(cardId)) {
        next.delete(cardId);
      } else {
        next.add(cardId);
      }
      return next;
    });
  }, []);

  // Transform app memories to list
  const appMemoriesList = useMemo(() => {
    const memories = appMemoriesData?.memories || {};
    return Object.entries(memories).map(([appId, mems]) => ({
      entityId: appId,
      memories: mems,
    }));
  }, [appMemoriesData]);

  // Transform website memories to list
  const websiteMemoriesList = useMemo(() => {
    const memories = websiteMemoriesData?.memories || {};
    return Object.entries(memories).map(([domain, mems]) => ({
      entityId: domain,
      memories: mems,
    }));
  }, [websiteMemoriesData]);

  const handleRefresh = useCallback(() => {
    refetchApps();
    refetchWebsites();
  }, [refetchApps, refetchWebsites]);

  const isRefreshing = isLoadingApps || isLoadingWebsites;

  const agentMemoriesActionInProgress = agentMemoriesSaving || agentMemoriesDeleting;

  return (
    <div className="space-y-6 py-8">
      {/* Memory Enable Toggle */}
      <DetailSectionCard
        title="Memory Settings"
        description="Configure whether this agent can store and retrieve memories across sessions."
      >
        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-700/70 bg-slate-950/60 px-4 py-3">
          <div className="flex-1">
            <p className="text-sm font-medium text-slate-100">Enable Memory</p>
            <p className="text-xs text-slate-400 mt-1">
              When enabled, this agent can save learnings, session IDs, and asset references so
              future runs can reference what happened.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={memoryEnabled}
            onClick={() => onMemoryEnabledChange(!memoryEnabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
              memoryEnabled ? 'bg-emerald-500' : 'bg-slate-700'
            } cursor-pointer`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                memoryEnabled ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </DetailSectionCard>

      {/* Agent-Level Memories */}
      <DetailSectionCard
        title="Agent Memories"
        description="General learnings and context for this agent. Stored as plain text."
        headerRight={
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {agentMemoriesUpdatedAt && (
              <span>Updated {new Date(agentMemoriesUpdatedAt).toLocaleDateString()}</span>
            )}
            {agentMemoriesByteLimit && (
              <span className="px-2 py-0.5 rounded bg-slate-800/60 border border-slate-700/40">
                {agentMemoriesSize.toLocaleString()} / {agentMemoriesByteLimit.toLocaleString()}{' '}
                bytes
              </span>
            )}
          </div>
        }
      >
        {agentMemoriesError && (
          <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {agentMemoriesError}
          </div>
        )}
        {agentMemoriesLoading ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          </div>
        ) : (
          <>
            <textarea
              className="min-h-[200px] w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-4 py-3 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
              value={agentMemoriesText}
              onChange={event => onAgentMemoriesTextChange(event.target.value)}
              placeholder="Summaries, IDs, and lessons go here..."
              disabled={agentMemoriesLoading || agentMemoriesActionInProgress}
            />
            <div className="flex justify-between mt-4">
              <button
                type="button"
                onClick={onDeleteAgentMemories}
                disabled={agentMemoriesActionInProgress || !agentMemoriesText.trim()}
                className="px-4 py-2 text-sm font-semibold text-red-400 hover:text-red-300 border border-red-500/30 rounded-lg hover:bg-red-500/10 disabled:opacity-50 transition-colors"
              >
                {agentMemoriesDeleting ? 'Deleting...' : 'Clear All'}
              </button>
              <button
                type="button"
                onClick={onSaveAgentMemories}
                disabled={agentMemoriesActionInProgress}
                className="px-4 py-2 text-sm font-semibold text-sky-100 border border-sky-400/30 bg-sky-500/20 rounded-lg hover:bg-sky-500/30 disabled:opacity-50 transition-colors"
              >
                {agentMemoriesSaving ? 'Saving...' : 'Save Memories'}
              </button>
            </div>
          </>
        )}
      </DetailSectionCard>

      {/* App-Specific Memories */}
      <DetailSectionCard
        title="App Memories"
        description="Memories associated with specific applications (by bundle ID). These help the agent learn about app-specific behaviors."
        headerRight={
          <button
            type="button"
            onClick={handleRefresh}
            className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors"
            title="Refresh"
          >
            <RefreshCcw size={14} className={isRefreshing ? 'animate-spin' : ''} />
          </button>
        }
      >
        {isLoadingApps ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          </div>
        ) : appMemoriesList.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-slate-500">
            <Package className="h-8 w-8 mb-2 opacity-50" />
            <p className="text-sm">No app memories</p>
            <p className="text-xs mt-1">
              App memories are created when the agent learns about specific applications.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {appMemoriesList.map(({ entityId, memories }) => (
              <MemoryCard
                key={entityId}
                entityId={entityId}
                entityType="app"
                memories={memories}
                agentId={agentId}
                isExpanded={expandedCards.has(`app:${entityId}`)}
                onToggleExpand={() => toggleCard(`app:${entityId}`)}
              />
            ))}
          </div>
        )}
      </DetailSectionCard>

      {/* Website-Specific Memories */}
      <DetailSectionCard
        title="Website Memories"
        description="Memories associated with specific websites (by domain). These help the agent remember website-specific patterns."
      >
        {isLoadingWebsites ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          </div>
        ) : websiteMemoriesList.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-slate-500">
            <Globe className="h-8 w-8 mb-2 opacity-50" />
            <p className="text-sm">No website memories</p>
            <p className="text-xs mt-1">
              Website memories are created when the agent learns about specific domains.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {websiteMemoriesList.map(({ entityId, memories }) => (
              <MemoryCard
                key={entityId}
                entityId={entityId}
                entityType="website"
                memories={memories}
                agentId={agentId}
                isExpanded={expandedCards.has(`website:${entityId}`)}
                onToggleExpand={() => toggleCard(`website:${entityId}`)}
              />
            ))}
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
}

export default MemoriesTab;
