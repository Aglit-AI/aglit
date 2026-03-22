import { useTypedTranslation } from '@/i18n';

import { useCallback, useMemo, useState } from 'react';

import { EntityMemory } from '@aglit-ai/types';
import { Edit2, Globe, Package, Plus, RefreshCcw, Save, Trash2 } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { ConfirmDialog, Dialog } from '../../../../components/Dialog';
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
  readOnly?: boolean;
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
// Entity Card Component (for 2x3 grid)
// =============================================================================

interface EntityCardProps {
  entityId: string;
  entityType: 'app' | 'website';
  memoryCount: number;
  onClick: () => void;
}

function EntityCard({ entityId, entityType, memoryCount, onClick }: EntityCardProps) {
  const { t } = useTypedTranslation();
  const Icon = entityType === 'app' ? Package : Globe;

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-start gap-2 p-4 rounded-xl border border-slate-700/60 bg-slate-900/50 hover:bg-slate-800/50 hover:border-slate-600 transition-all text-left group"
    >
      <div className="flex items-center gap-2 w-full">
        <div className="p-2 rounded-lg bg-slate-800/60 group-hover:bg-slate-700/60 transition-colors">
          <Icon size={16} className="text-slate-400 group-hover:text-slate-300" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-slate-200 truncate" title={entityId}>
            {entityId}
          </p>
          <p className="text-xs text-slate-500">
            {t('agents.memories.entityCount', { count: memoryCount })}
          </p>
        </div>
      </div>
    </button>
  );
}

// =============================================================================
// Memory Dialog Component
// =============================================================================

interface MemoryDialogProps {
  isOpen: boolean;
  onClose: () => void;
  entityId: string;
  entityType: 'app' | 'website';
  memories: EntityMemory[];
  agentId: string;
}

function MemoryDialog({
  isOpen,
  onClose,
  entityId,
  entityType,
  memories,
  agentId,
}: MemoryDialogProps) {
  const { t } = useTypedTranslation();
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
      toast.success(t('agents.memories.created'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.memories.createFailed'));
    }
  }, [agentId, entityId, entityType, newContent, createAppMemory, createWebsiteMemory, toast, t]);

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
        toast.success(t('agents.memories.updated'));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('agents.memories.updateFailed'));
      }
    },
    [agentId, entityId, entityType, editingContent, updateAppMemory, updateWebsiteMemory, toast, t]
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
      toast.success(t('agents.memories.deleted'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.memories.deleteFailed'));
    }
  }, [
    agentId,
    entityId,
    entityType,
    memoryToDelete,
    deleteAppMemory,
    deleteWebsiteMemory,
    toast,
    t,
  ]);

  const isPending =
    createAppMemory.isPending ||
    updateAppMemory.isPending ||
    createWebsiteMemory.isPending ||
    updateWebsiteMemory.isPending;

  const Icon = entityType === 'app' ? Package : Globe;
  const typeLabel =
    entityType === 'app' ? t('agents.memories.type.app') : t('agents.memories.type.website');

  // Reset state when dialog closes
  const handleClose = useCallback(() => {
    setIsCreating(false);
    setNewContent('');
    setEditingId(null);
    setEditingContent('');
    onClose();
  }, [onClose]);

  return (
    <>
      <Dialog isOpen={isOpen} onClose={handleClose} maxWidth="2xl" showCloseButton>
        <div className="p-6">
          {/* Header */}
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2.5 rounded-xl bg-slate-800/60">
              <Icon size={20} className="text-slate-300" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">{entityId}</h2>
              <p className="text-sm text-slate-400">
                {t('agents.memories.dialog.header', { type: typeLabel, count: memories.length })}
              </p>
            </div>
          </div>

          {/* Add Memory Button */}
          {!isCreating && (
            <button
              type="button"
              onClick={() => setIsCreating(true)}
              className="mb-4 inline-flex items-center gap-2 px-3 py-2 text-sm text-sky-400 hover:text-sky-300 border border-sky-500/30 rounded-lg hover:bg-sky-500/10 transition-colors"
            >
              <Plus size={16} /> {t('agents.memories.actions.addMemory')}
            </button>
          )}

          {/* New Memory Form */}
          {isCreating && (
            <div className="mb-4 p-4 border border-slate-700/60 rounded-xl bg-slate-950/50 space-y-3">
              <textarea
                value={newContent}
                onChange={e => setNewContent(e.target.value)}
                placeholder={t('agents.memories.placeholders.content')}
                className="w-full p-3 text-sm border border-slate-700/60 rounded-lg min-h-[100px] resize-none bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-400/50"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreating(false);
                    setNewContent('');
                  }}
                  className="px-3 py-1.5 text-sm border border-slate-700/60 rounded-lg text-slate-300 hover:bg-slate-800"
                >
                  {t('common.action.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleCreate}
                  disabled={!newContent.trim() || isPending}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  <Save size={14} /> {t('common.action.save')}
                </button>
              </div>
            </div>
          )}

          {/* Memory List */}
          <div className="space-y-3 max-h-[400px] overflow-y-auto">
            {memories.length === 0 && !isCreating ? (
              <div className="flex flex-col items-center justify-center py-12 text-slate-500">
                <Icon className="h-10 w-10 mb-3 opacity-40" />
                <p className="text-sm">{t('agents.memories.empty.title')}</p>
                <p className="text-xs mt-1">{t('agents.memories.empty.description')}</p>
              </div>
            ) : (
              memories.map(memory => (
                <div
                  key={memory.id}
                  className="p-4 border border-slate-700/40 rounded-xl bg-slate-950/30"
                >
                  {editingId === memory.id ? (
                    <div className="space-y-3">
                      <textarea
                        value={editingContent}
                        onChange={e => setEditingContent(e.target.value)}
                        className="w-full p-3 text-sm border border-slate-700/60 rounded-lg min-h-[100px] resize-none bg-slate-950 text-slate-200 focus:outline-none focus:border-sky-400/50"
                        autoFocus
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setEditingContent('');
                          }}
                          className="px-3 py-1.5 text-sm border border-slate-700/60 rounded-lg text-slate-300 hover:bg-slate-800"
                        >
                          {t('common.action.cancel')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdate(memory.id)}
                          disabled={!editingContent.trim() || isPending}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                        >
                          <Save size={14} /> {t('common.action.save')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm text-slate-300 whitespace-pre-wrap">{memory.content}</p>
                      <div className="flex items-center justify-between mt-3 pt-3 border-t border-slate-700/40 text-xs text-slate-500">
                        <span>
                          {t('agents.memories.updatedAt', {
                            date: new Date(memory.updatedAt).toLocaleDateString(),
                          })}
                        </span>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(memory.id);
                              setEditingContent(memory.content);
                            }}
                            className="p-1.5 hover:bg-slate-800 rounded-lg transition-colors"
                            title={t('common.action.edit')}
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setMemoryToDelete(memory.id)}
                            className="p-1.5 hover:bg-red-500/20 hover:text-red-400 rounded-lg transition-colors"
                            title={t('common.action.delete')}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        isOpen={!!memoryToDelete}
        onClose={() => setMemoryToDelete(null)}
        onConfirm={handleDelete}
        title={t('agents.memories.deleteDialog.title')}
        message={t('agents.memories.deleteDialog.message')}
        confirmText={t('common.action.delete')}
        cancelText={t('common.action.cancel')}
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
  readOnly = false,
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
  const { t } = useTypedTranslation();
  const agentId = item.id;

  if (readOnly) {
    return (
      <div className="space-y-6 py-8">
        <DetailSectionCard
          title={t('agents.memories.settings.title')}
          description={t('agents.memories.settings.description')}
        >
          <div className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-4 py-3 text-sm text-slate-300">
            Managed agents are read-only. Open the Workspaces page to update linked memories and
            policies.
          </div>
        </DetailSectionCard>
      </div>
    );
  }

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

  // Selected entity for dialog
  const [selectedEntity, setSelectedEntity] = useState<{
    entityId: string;
    entityType: 'app' | 'website';
  } | null>(null);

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

  // Get memories for selected entity
  const selectedMemories = useMemo(() => {
    if (!selectedEntity) return [];
    if (selectedEntity.entityType === 'app') {
      return appMemoriesList.find(a => a.entityId === selectedEntity.entityId)?.memories || [];
    }
    return websiteMemoriesList.find(w => w.entityId === selectedEntity.entityId)?.memories || [];
  }, [selectedEntity, appMemoriesList, websiteMemoriesList]);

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
        title={t('agents.memories.settings.title')}
        description={t('agents.memories.settings.description')}
      >
        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-700/70 bg-slate-950/60 px-4 py-3">
          <div className="flex-1">
            <p className="text-sm font-medium text-slate-100">
              {t('agents.memories.settings.enable')}
            </p>
            <p className="text-xs text-slate-400 mt-1">
              {t('agents.memories.settings.enableDescription')}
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
        title={t('agents.memories.agent.title')}
        description={t('agents.memories.agent.description')}
        headerRight={
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {agentMemoriesUpdatedAt && (
              <span>
                {t('agents.memories.updatedAt', {
                  date: new Date(agentMemoriesUpdatedAt).toLocaleDateString(),
                })}
              </span>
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
              placeholder={t('agents.memories.agent.placeholder')}
              disabled={agentMemoriesLoading || agentMemoriesActionInProgress}
            />
            <div className="flex justify-between mt-4">
              <button
                type="button"
                onClick={onDeleteAgentMemories}
                disabled={agentMemoriesActionInProgress || !agentMemoriesText.trim()}
                className="px-4 py-2 text-sm font-semibold text-red-400 hover:text-red-300 border border-red-500/30 rounded-lg hover:bg-red-500/10 disabled:opacity-50 transition-colors"
              >
                {agentMemoriesDeleting
                  ? t('common.status.deleting')
                  : t('agents.memories.agent.clearAll')}
              </button>
              <button
                type="button"
                onClick={onSaveAgentMemories}
                disabled={agentMemoriesActionInProgress}
                className="px-4 py-2 text-sm font-semibold text-sky-100 border border-sky-400/30 bg-sky-500/20 rounded-lg hover:bg-sky-500/30 disabled:opacity-50 transition-colors"
              >
                {agentMemoriesSaving
                  ? t('common.status.saving')
                  : t('agents.memories.agent.saveMemories')}
              </button>
            </div>
          </>
        )}
      </DetailSectionCard>

      {/* App-Specific Memories */}
      <DetailSectionCard
        title={t('agents.memories.app.title')}
        description={t('agents.memories.app.description')}
        headerRight={
          <button
            type="button"
            onClick={handleRefresh}
            className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors"
            title={t('common.action.refresh')}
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
            <p className="text-sm">{t('agents.memories.app.emptyTitle')}</p>
            <p className="text-xs mt-1">{t('agents.memories.app.emptyDescription')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {appMemoriesList.slice(0, 6).map(({ entityId, memories }) => (
              <EntityCard
                key={entityId}
                entityId={entityId}
                entityType="app"
                memoryCount={memories.length}
                onClick={() => setSelectedEntity({ entityId, entityType: 'app' })}
              />
            ))}
            {appMemoriesList.length > 6 && (
              <div className="col-span-2 text-center text-xs text-slate-500 pt-2">
                {t('agents.memories.app.moreApps', { count: appMemoriesList.length - 6 })}
              </div>
            )}
          </div>
        )}
      </DetailSectionCard>

      {/* Website-Specific Memories */}
      <DetailSectionCard
        title={t('agents.memories.website.title')}
        description={t('agents.memories.website.description')}
      >
        {isLoadingWebsites ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          </div>
        ) : websiteMemoriesList.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-slate-500">
            <Globe className="h-8 w-8 mb-2 opacity-50" />
            <p className="text-sm">{t('agents.memories.website.emptyTitle')}</p>
            <p className="text-xs mt-1">{t('agents.memories.website.emptyDescription')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {websiteMemoriesList.slice(0, 6).map(({ entityId, memories }) => (
              <EntityCard
                key={entityId}
                entityId={entityId}
                entityType="website"
                memoryCount={memories.length}
                onClick={() => setSelectedEntity({ entityId, entityType: 'website' })}
              />
            ))}
            {websiteMemoriesList.length > 6 && (
              <div className="col-span-2 text-center text-xs text-slate-500 pt-2">
                {t('agents.memories.website.moreWebsites', {
                  count: websiteMemoriesList.length - 6,
                })}
              </div>
            )}
          </div>
        )}
      </DetailSectionCard>

      {/* Memory Dialog */}
      {selectedEntity && (
        <MemoryDialog
          isOpen={!!selectedEntity}
          onClose={() => setSelectedEntity(null)}
          entityId={selectedEntity.entityId}
          entityType={selectedEntity.entityType}
          memories={selectedMemories}
          agentId={agentId}
        />
      )}
    </div>
  );
}

export default MemoriesTab;
