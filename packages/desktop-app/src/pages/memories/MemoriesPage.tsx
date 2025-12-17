import { useCallback, useMemo, useState } from 'react';

import { EntityMemory } from '@aglit-ai/types';
import {
  Brain,
  Edit2,
  Globe,
  Package,
  Plus,
  RefreshCcw,
  Save,
  Trash2,
} from 'lucide-react';

import { ConfirmDialog } from '../../components/Dialog';
import { ListCard } from '../../components/ListCard';
import {
  type BaseListItem,
  DetailView,
  type FilterPill,
  SearchList,
  SearchListLayout,
  type TabConfig,
} from '../../components/layouts';
import {
  useAppMemories,
  useCreateAppMemory,
  useCreateWebsiteMemory,
  useDeleteAppMemory,
  useDeleteWebsiteMemory,
  useUpdateAppMemory,
  useUpdateWebsiteMemory,
  useWebsiteMemories,
} from '../../hooks/useMemories';
import { useToast } from '../../hooks/useToast';

// =============================================================================
// Types
// =============================================================================

type MemoryFilter = 'apps' | 'websites';

interface MemoryListItem extends BaseListItem {
  entityId: string;
  memoryCount: number;
  type: 'app' | 'website';
}

// =============================================================================
// Memory Detail Tab Content
// =============================================================================

interface MemoryDetailTabProps {
  item: MemoryListItem;
  memories: EntityMemory[];
  activeFilter: MemoryFilter;
  isCreating: boolean;
  setIsCreating: (val: boolean) => void;
  newMemoryContent: string;
  setNewMemoryContent: (val: string) => void;
  editingMemoryId: string | null;
  setEditingMemoryId: (val: string | null) => void;
  editingContent: string;
  setEditingContent: (val: string) => void;
  onCreateMemory: () => Promise<void>;
  onUpdateMemory: (memoryId: string) => Promise<void>;
  onDeleteMemory: (entityId: string, memoryId: string) => void;
  isCreatingPending: boolean;
  isUpdatingPending: boolean;
}

function MemoryDetailTab({
  item,
  memories,
  activeFilter,
  isCreating,
  setIsCreating,
  newMemoryContent,
  setNewMemoryContent,
  editingMemoryId,
  setEditingMemoryId,
  editingContent,
  setEditingContent,
  onCreateMemory,
  onUpdateMemory,
  onDeleteMemory,
  isCreatingPending,
  isUpdatingPending,
}: MemoryDetailTabProps) {
  const startEditing = useCallback((memory: EntityMemory) => {
    setEditingMemoryId(memory.id);
    setEditingContent(memory.content);
  }, [setEditingMemoryId, setEditingContent]);

  const cancelEditing = useCallback(() => {
    setEditingMemoryId(null);
    setEditingContent('');
  }, [setEditingMemoryId, setEditingContent]);

  return (
    <div className="space-y-4">
      {/* Add memory button */}
      {!isCreating && (
        <button
          onClick={() => setIsCreating(true)}
          className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30"
        >
          <Plus size={16} /> Add Memory
        </button>
      )}

      {/* New memory form */}
      {isCreating && (
        <div className="p-4 border border-slate-700/60 rounded-xl bg-slate-900/50 space-y-3">
          <textarea
            value={newMemoryContent}
            onChange={e => setNewMemoryContent(e.target.value)}
            placeholder="Enter memory content..."
            className="w-full p-3 text-sm border border-slate-700/60 rounded-lg min-h-[100px] resize-none bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-400/50"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setIsCreating(false);
                setNewMemoryContent('');
              }}
              className="px-3 py-1.5 text-sm border border-slate-700/60 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={onCreateMemory}
              disabled={!newMemoryContent.trim() || isCreatingPending}
              className="inline-flex items-center gap-2 px-3 py-1.5 text-sm rounded-lg border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:border-sky-400/50 hover:bg-sky-500/30 disabled:opacity-50 transition-colors"
            >
              <Save size={14} />
              Save
            </button>
          </div>
        </div>
      )}

      {/* Existing memories */}
      {memories.length === 0 && !isCreating ? (
        <div className="flex flex-col items-center justify-center py-12 text-slate-500">
          <Brain className="h-10 w-10 mb-3 opacity-50" />
          <p>No memories yet</p>
          <p className="text-sm">Add a memory to help agents learn about this {activeFilter === 'apps' ? 'app' : 'website'}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {memories.map(memory => (
            <div key={memory.id} className="p-4 border border-slate-700/60 rounded-xl bg-slate-900/50 space-y-2">
              {editingMemoryId === memory.id ? (
                <>
                  <textarea
                    value={editingContent}
                    onChange={e => setEditingContent(e.target.value)}
                    className="w-full p-3 text-sm border border-slate-700/60 rounded-lg min-h-[100px] resize-none bg-slate-950 text-slate-200 focus:outline-none focus:border-sky-400/50"
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={cancelEditing}
                      className="px-3 py-1.5 text-sm border border-slate-700/60 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => onUpdateMemory(memory.id)}
                      disabled={!editingContent.trim() || isUpdatingPending}
                      className="inline-flex items-center gap-2 px-3 py-1.5 text-sm rounded-lg border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:border-sky-400/50 hover:bg-sky-500/30 disabled:opacity-50 transition-colors"
                    >
                      <Save size={14} />
                      Save
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-slate-300 whitespace-pre-wrap">{memory.content}</p>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>
                      Updated {new Date(memory.updatedAt).toLocaleDateString()}
                    </span>
                    <div className="flex gap-2">
                      <button
                        onClick={() => startEditing(memory)}
                        className="p-1.5 hover:bg-slate-800 rounded-lg transition-colors"
                        title="Edit memory"
                      >
                        <Edit2 size={14} />
                      </button>
                      <button
                        onClick={() => onDeleteMemory(item.entityId, memory.id)}
                        className="p-1.5 hover:bg-red-500/20 hover:text-red-400 rounded-lg transition-colors"
                        title="Delete memory"
                      >
                        <Trash2 size={14} />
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
  );
}

// =============================================================================
// Main Component
// =============================================================================

export function MemoriesPage() {
  const [activeFilter, setActiveFilter] = useState<MemoryFilter>('apps');
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [newMemoryContent, setNewMemoryContent] = useState('');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [memoryToDelete, setMemoryToDelete] = useState<{
    entityId: string;
    memoryId: string;
  } | null>(null);

  const toast = useToast();

  // App memories
  const {
    data: appMemoriesData,
    isLoading: isLoadingApps,
    refetch: refetchApps,
  } = useAppMemories();
  const createAppMemory = useCreateAppMemory();
  const updateAppMemory = useUpdateAppMemory();
  const deleteAppMemory = useDeleteAppMemory();

  // Website memories
  const {
    data: websiteMemoriesData,
    isLoading: isLoadingWebsites,
    refetch: refetchWebsites,
  } = useWebsiteMemories();
  const createWebsiteMemory = useCreateWebsiteMemory();
  const updateWebsiteMemory = useUpdateWebsiteMemory();
  const deleteWebsiteMemory = useDeleteWebsiteMemory();

  const isLoading = activeFilter === 'apps' ? isLoadingApps : isLoadingWebsites;

  // Filter pills
  const appCount = Object.keys(appMemoriesData?.memories || {}).length;
  const websiteCount = Object.keys(websiteMemoriesData?.memories || {}).length;

  const filters: FilterPill[] = useMemo(() => [
    { id: 'apps', label: 'Apps', count: appCount },
    { id: 'websites', label: 'Websites', count: websiteCount },
  ], [appCount, websiteCount]);

  // Transform data to list items
  const listItems = useMemo((): MemoryListItem[] => {
    const now = new Date().toISOString();
    if (activeFilter === 'apps') {
      const memories = appMemoriesData?.memories || {};
      return Object.entries(memories).map(([appId, mems]) => ({
        id: appId,
        entityId: appId,
        name: appId,
        description: `${mems.length} ${mems.length === 1 ? 'memory' : 'memories'}`,
        createdAt: mems[0]?.createdAt || now,
        memoryCount: mems.length,
        type: 'app' as const,
        icon: <Package size={18} className="text-slate-400" />,
      }));
    } else {
      const memories = websiteMemoriesData?.memories || {};
      return Object.entries(memories).map(([domain, mems]) => ({
        id: domain,
        entityId: domain,
        name: domain,
        description: `${mems.length} ${mems.length === 1 ? 'memory' : 'memories'}`,
        createdAt: mems[0]?.createdAt || now,
        memoryCount: mems.length,
        type: 'website' as const,
        icon: <Globe size={18} className="text-slate-400" />,
      }));
    }
  }, [activeFilter, appMemoriesData, websiteMemoriesData]);

  // Filter items by search query
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return listItems;
    const query = searchQuery.toLowerCase();
    return listItems.filter(item => item.name.toLowerCase().includes(query));
  }, [listItems, searchQuery]);

  // Get selected item
  const selectedItem = useMemo(() => {
    if (!selectedEntityId) return null;
    return listItems.find(item => item.entityId === selectedEntityId) || null;
  }, [selectedEntityId, listItems]);

  // Get memories for selected entity
  const selectedMemories = useMemo((): EntityMemory[] => {
    if (!selectedEntityId) return [];
    if (activeFilter === 'apps') {
      return appMemoriesData?.memories?.[selectedEntityId] || [];
    } else {
      return websiteMemoriesData?.memories?.[selectedEntityId] || [];
    }
  }, [selectedEntityId, activeFilter, appMemoriesData, websiteMemoriesData]);

  // Handlers
  const handleRefresh = useCallback(() => {
    if (activeFilter === 'apps') {
      refetchApps();
    } else {
      refetchWebsites();
    }
  }, [activeFilter, refetchApps, refetchWebsites]);

  const handleFilterChange = useCallback((filterId: string) => {
    setActiveFilter(filterId as MemoryFilter);
    setSelectedEntityId(null);
    setIsCreating(false);
    setEditingMemoryId(null);
  }, []);

  const handleSelectEntity = useCallback((entityId: string) => {
    setSelectedEntityId(entityId);
    setIsCreating(false);
    setEditingMemoryId(null);
  }, []);

  const handleCreateMemory = useCallback(async () => {
    if (!selectedEntityId || !newMemoryContent.trim()) return;

    try {
      if (activeFilter === 'apps') {
        await createAppMemory.mutateAsync({
          appId: selectedEntityId,
          content: newMemoryContent.trim(),
        });
      } else {
        await createWebsiteMemory.mutateAsync({
          domain: selectedEntityId,
          content: newMemoryContent.trim(),
        });
      }
      setNewMemoryContent('');
      setIsCreating(false);
      toast.success('Memory created successfully');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to create memory');
    }
  }, [activeFilter, selectedEntityId, newMemoryContent, createAppMemory, createWebsiteMemory, toast]);

  const handleUpdateMemory = useCallback(
    async (memoryId: string) => {
      if (!selectedEntityId || !editingContent.trim()) return;

      try {
        if (activeFilter === 'apps') {
          await updateAppMemory.mutateAsync({
            appId: selectedEntityId,
            memoryId,
            content: editingContent.trim(),
          });
        } else {
          await updateWebsiteMemory.mutateAsync({
            domain: selectedEntityId,
            memoryId,
            content: editingContent.trim(),
          });
        }
        setEditingMemoryId(null);
        setEditingContent('');
        toast.success('Memory updated successfully');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to update memory');
      }
    },
    [activeFilter, selectedEntityId, editingContent, updateAppMemory, updateWebsiteMemory, toast]
  );

  const handleDeleteMemory = useCallback(async () => {
    if (!memoryToDelete) return;

    try {
      if (activeFilter === 'apps') {
        await deleteAppMemory.mutateAsync({
          appId: memoryToDelete.entityId,
          memoryId: memoryToDelete.memoryId,
        });
      } else {
        await deleteWebsiteMemory.mutateAsync({
          domain: memoryToDelete.entityId,
          memoryId: memoryToDelete.memoryId,
        });
      }
      setMemoryToDelete(null);
      toast.success('Memory deleted successfully');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete memory');
    }
  }, [activeFilter, memoryToDelete, deleteAppMemory, deleteWebsiteMemory, toast]);

  // Render list item
  const renderItem = useCallback(
    (item: MemoryListItem, _isSelected: boolean, onClick: () => void) => (
      <ListCard
        key={item.id}
        id={item.id}
        title={item.name}
        description={item.description}
        icon={item.icon}
        onClick={onClick}
        actionLabel="View"
      />
    ),
    []
  );

  // Detail view tabs
  const detailTabs: TabConfig[] = useMemo(() => {
    if (!selectedItem) return [];
    return [
      {
        id: 'memories',
        label: 'Memories',
        icon: <Brain size={16} />,
        component: () => (
          <MemoryDetailTab
            item={selectedItem}
            memories={selectedMemories}
            activeFilter={activeFilter}
            isCreating={isCreating}
            setIsCreating={setIsCreating}
            newMemoryContent={newMemoryContent}
            setNewMemoryContent={setNewMemoryContent}
            editingMemoryId={editingMemoryId}
            setEditingMemoryId={setEditingMemoryId}
            editingContent={editingContent}
            setEditingContent={setEditingContent}
            onCreateMemory={handleCreateMemory}
            onUpdateMemory={handleUpdateMemory}
            onDeleteMemory={(entityId, memoryId) => setMemoryToDelete({ entityId, memoryId })}
            isCreatingPending={createAppMemory.isPending || createWebsiteMemory.isPending}
            isUpdatingPending={updateAppMemory.isPending || updateWebsiteMemory.isPending}
          />
        ),
      },
    ];
  }, [
    selectedItem,
    selectedMemories,
    activeFilter,
    isCreating,
    newMemoryContent,
    editingMemoryId,
    editingContent,
    createAppMemory.isPending,
    createWebsiteMemory.isPending,
    updateAppMemory.isPending,
    updateWebsiteMemory.isPending,
    handleCreateMemory,
    handleUpdateMemory,
  ]);

  return (
    <>
      <div className="flex h-full flex-col">
        <SearchListLayout
          selectedId={selectedEntityId}
          onBack={() => setSelectedEntityId(null)}
        >
          <SearchList
            items={filteredItems}
            selectedId={selectedEntityId}
            onSelect={handleSelectEntity}
            loading={isLoading}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder={`Search ${activeFilter}...`}
            filters={filters}
            activeFilter={activeFilter}
            onFilterChange={handleFilterChange}
            pageTitle="Memories"
            pageDescription="App and website memories help agents learn from interactions"
            headerActions={
              <button
                onClick={handleRefresh}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors"
                title="Refresh"
              >
                <RefreshCcw size={16} className={isLoading ? 'animate-spin' : ''} />
              </button>
            }
            renderItem={renderItem}
            emptyStateTitle={`No ${activeFilter} with memories`}
            emptyStateDescription={`Memories will appear here when agents learn about ${activeFilter === 'apps' ? 'applications' : 'websites'}`}
            noResultsTitle="No results found"
            noResultsDescription="Try a different search term"
          />

          <DetailView
            item={selectedItem}
            tabs={detailTabs}
            title={selectedItem?.name}
            titleIcon={selectedItem?.type === 'app' ? <Package size={20} /> : <Globe size={20} />}
            subtitle={selectedItem ? `${selectedMemories.length} ${selectedMemories.length === 1 ? 'memory' : 'memories'}` : undefined}
            emptyStateTitle="Select an item"
            emptyStateDescription={`Select an ${activeFilter === 'apps' ? 'app' : 'website'} to view its memories`}
            emptyStateIcon={<Brain size={48} className="text-slate-600" />}
            onBack={() => setSelectedEntityId(null)}
            showFooter={false}
            actions={[]}
          />
        </SearchListLayout>
      </div>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        isOpen={!!memoryToDelete}
        onClose={() => setMemoryToDelete(null)}
        onConfirm={handleDeleteMemory}
        title="Delete Memory"
        message="Are you sure you want to delete this memory? This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
      />
    </>
  );
}

export default MemoriesPage;
