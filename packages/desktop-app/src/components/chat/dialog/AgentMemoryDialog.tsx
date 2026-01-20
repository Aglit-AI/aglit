import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useState } from 'react';

import type { AgentFact, AgentShortcut, Task } from '@aglit-ai/types';
import { Brain, CalendarClock, Lightbulb, Pencil, Pin, Plus, Trash2, X, Zap } from 'lucide-react';

import { useTasks } from '../../../hooks/useTasks';
import { Dialog } from '../../Dialog';

// Helper to call API via IPC (for overlay window) or REST
async function apiCall<T>(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  const electronAPI = (
    window as { electronAPI?: { invoke: (channel: string, data: unknown) => Promise<unknown> } }
  ).electronAPI;

  if (electronAPI) {
    // Use IPC in Electron context
    const result = await electronAPI.invoke('api', {
      method,
      path,
      body,
    });
    return result as T;
  } else {
    // Fall back to REST
    const response = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      throw new Error(`API call failed: ${response.statusText}`);
    }
    return response.json();
  }
}

export type AgentMemoryTab = 'learnings' | 'facts' | 'shortcuts' | 'tasks';

interface EntityMemory {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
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
  agentName: string;
}

export const AgentMemoryDialog = memo(function AgentMemoryDialog({
  isOpen,
  onClose,
  agentId,
  agentName,
}: AgentMemoryDialogProps) {
  const { t } = useTypedTranslation();
  const [activeTab, setActiveTab] = useState<AgentMemoryTab>('learnings');
  const [memories, setMemories] = useState<AgentMemoriesData | null>(null);
  const [facts, setFacts] = useState<AgentFact[]>([]);
  const [shortcuts, setShortcuts] = useState<AgentShortcut[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  // For editing learnings
  const [editingOverall, setEditingOverall] = useState(false);
  const [overallEditText, setOverallEditText] = useState('');
  const [editingMemory, setEditingMemory] = useState<{
    type: 'app' | 'website';
    key: string; // appId or urlKey
    memoryId: string;
  } | null>(null);
  const [memoryEditContent, setMemoryEditContent] = useState('');

  // Fetch tasks
  const { data: tasks = [], isLoading: tasksLoading } = useTasks();

  // Fetch memories when dialog opens
  useEffect(() => {
    if (!isOpen || !agentId) return;

    const fetchMemories = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiCall<{
          memories: AgentMemoriesData;
          facts: AgentFact[];
          shortcuts: AgentShortcut[];
          memoryEnabled: boolean;
        }>('GET', `/agents/${agentId}/memories`);
        setMemories(data.memories);
        setFacts(data.facts || []);
        setShortcuts(data.shortcuts || []);
        setMemoryEnabled(data.memoryEnabled ?? true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load memories');
      } finally {
        setLoading(false);
      }
    };

    void fetchMemories();
  }, [isOpen, agentId]);

  // Save facts
  const handleSaveFacts = useCallback(
    async (updatedFacts: AgentFact[]) => {
      setSaving(true);
      setError(null);
      try {
        const data = await apiCall<{ facts: AgentFact[] }>('PUT', `/agents/${agentId}/facts`, {
          facts: updatedFacts,
        });
        setFacts(data.facts || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save facts');
      } finally {
        setSaving(false);
      }
    },
    [agentId]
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
      const data = await apiCall<{ overall: AgentMemoriesData['overall'] }>(
        'PUT',
        `/agents/${agentId}/memories/overall`,
        { text: overallEditText }
      );
      setMemories(prev => (prev ? { ...prev, overall: data.overall } : prev));
      setEditingOverall(false);
      setOverallEditText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update overall memories');
    } finally {
      setSaving(false);
    }
  }, [agentId, overallEditText]);

  // Delete overall memories
  const handleDeleteOverall = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      await apiCall<{ success: boolean }>('DELETE', `/agents/${agentId}/memories/overall`);
      setMemories(prev => (prev ? { ...prev, overall: null } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete overall memories');
    } finally {
      setSaving(false);
    }
  }, [agentId]);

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
      let url: string;
      let body: Record<string, string>;

      if (type === 'app') {
        url = `/agents/${agentId}/memories/apps/${encodeURIComponent(key)}/${memoryId}`;
        body = { content: memoryEditContent };
      } else {
        url = `/agents/${agentId}/memories/websites/${memoryId}`;
        body = { urlKey: key, content: memoryEditContent };
      }

      const data = await apiCall<{ memory: EntityMemory }>('PUT', url, body);

      // Update local state
      setMemories(prev => {
        if (!prev) return prev;
        if (type === 'app') {
          const updatedApps = { ...prev.apps };
          if (updatedApps[key]) {
            updatedApps[key] = updatedApps[key].map(m => (m.id === memoryId ? data.memory : m));
          }
          return { ...prev, apps: updatedApps };
        } else {
          const updatedWebsites = { ...prev.websites };
          if (updatedWebsites[key]) {
            updatedWebsites[key] = updatedWebsites[key].map(m =>
              m.id === memoryId ? data.memory : m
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
  }, [agentId, editingMemory, memoryEditContent]);

  // Delete a memory
  const handleDeleteMemory = useCallback(
    async (type: 'app' | 'website', key: string, memoryId: string) => {
      setSaving(true);
      setError(null);
      try {
        let url: string;
        let body: Record<string, string> | undefined;

        if (type === 'app') {
          url = `/agents/${agentId}/memories/apps/${encodeURIComponent(key)}/${memoryId}`;
          body = undefined;
        } else {
          url = `/agents/${agentId}/memories/websites/${memoryId}`;
          body = { urlKey: key };
        }

        await apiCall<{ success: boolean }>('DELETE', url, body);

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
    [agentId]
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
        const data = await apiCall<{ shortcuts: AgentShortcut[] }>(
          'PUT',
          `/agents/${agentId}/shortcuts`,
          {
            shortcuts: updatedShortcuts,
          }
        );
        setShortcuts(data.shortcuts || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save shortcuts');
      } finally {
        setSaving(false);
      }
    },
    [agentId]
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

  const tabs: { id: AgentMemoryTab; label: string; icon: React.ReactNode }[] = [
    { id: 'learnings', label: 'Learnings', icon: <Lightbulb className="h-3.5 w-3.5" /> },
    { id: 'facts', label: 'Facts', icon: <Pin className="h-3.5 w-3.5" /> },
    { id: 'shortcuts', label: 'Shortcuts', icon: <Zap className="h-3.5 w-3.5" /> },
    { id: 'tasks', label: 'Tasks', icon: <CalendarClock className="h-3.5 w-3.5" /> },
  ];

  const customHeader = (
    <div className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 bg-slate-800/60 border-b border-slate-700/40 flex-shrink-0">
      <div className="flex items-center gap-2">
        <Brain className="h-4 w-4 text-sky-400" />
        <h2 className="text-[11px] sm:text-xs font-semibold text-slate-200">{agentName} Memory</h2>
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

  const renderFactsTab = () => {
    return (
      <div className="space-y-4">
        <div className="text-xs text-slate-400 mb-3">
          Facts are things you want the agent to always remember. The AI cannot change or forget
          these.
        </div>

        {/* Add new fact form */}
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3 space-y-2">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-300 uppercase tracking-wide">
            <Plus className="h-3 w-3" />
            Add New Fact
          </div>
          <input
            type="text"
            value={newFactContent}
            onChange={e => setNewFactContent(e.target.value)}
            placeholder="e.g., My dog's name is Max"
            className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
          />
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newFactCategory}
              onChange={e => setNewFactCategory(e.target.value)}
              placeholder="Category (optional)"
              className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            />
            <button
              type="button"
              onClick={handleAddFact}
              disabled={!newFactContent.trim() || saving}
              className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Add
            </button>
          </div>
        </div>

        {/* Facts list */}
        {facts.length === 0 ? (
          <div className="text-center py-6 text-slate-400 text-xs">
            No facts yet. Add facts you want the agent to always remember.
          </div>
        ) : (
          <div className="space-y-2">
            {facts.map(fact => (
              <div
                key={fact.id}
                className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3"
              >
                {editingFactId === fact.id ? (
                  <div className="space-y-2">
                    <textarea
                      value={editContent}
                      onChange={e => setEditContent(e.target.value)}
                      rows={2}
                      className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={editCategory}
                        onChange={e => setEditCategory(e.target.value)}
                        placeholder="Category (optional)"
                        className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                      />
                      <button
                        type="button"
                        onClick={handleSaveEdit}
                        disabled={!editContent.trim() || saving}
                        className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        className="rounded-md border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs text-slate-200">{fact.content}</p>
                      {fact.category && (
                        <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] bg-sky-500/20 text-sky-300">
                          {fact.category}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(fact)}
                        className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors"
                        title="Edit"
                      >
                        <svg
                          className="w-3 h-3"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteFact(fact.id)}
                        disabled={saving}
                        className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
                        title="Delete"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderShortcutsTab = () => {
    return (
      <div className="space-y-4">
        <div className="text-xs text-slate-400 mb-3">
          Shortcuts map phrases to specific tools. When you say the phrase, the tool runs with the
          specified parameters.
        </div>

        {/* Add new shortcut form */}
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3 space-y-2">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-300 uppercase tracking-wide">
            <Plus className="h-3 w-3" />
            Add New Shortcut
          </div>
          <input
            type="text"
            value={newShortcutPhrase}
            onChange={e => setNewShortcutPhrase(e.target.value)}
            placeholder="Trigger phrase (e.g., 'check my calendar')"
            className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={newShortcutToolId}
              onChange={e => setNewShortcutToolId(e.target.value)}
              placeholder="Tool ID (e.g., p1_calendar)"
              className="rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            />
            <input
              type="text"
              value={newShortcutToolName}
              onChange={e => setNewShortcutToolName(e.target.value)}
              placeholder="Display name (optional)"
              className="rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            />
          </div>
          <textarea
            value={newShortcutParams}
            onChange={e => setNewShortcutParams(e.target.value)}
            placeholder='Parameters as JSON (e.g., {"action": "list"})'
            rows={2}
            className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none font-mono"
          />
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newShortcutDescription}
              onChange={e => setNewShortcutDescription(e.target.value)}
              placeholder="Description (optional)"
              className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            />
            <button
              type="button"
              onClick={handleAddShortcut}
              disabled={!newShortcutPhrase.trim() || !newShortcutToolId.trim() || saving}
              className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Add
            </button>
          </div>
        </div>

        {/* Shortcuts list */}
        {shortcuts.length === 0 ? (
          <div className="text-center py-6 text-slate-400 text-xs">
            No shortcuts yet. Add shortcuts to quickly trigger tools with specific parameters.
          </div>
        ) : (
          <div className="space-y-2">
            {shortcuts.map(shortcut => (
              <div
                key={shortcut.id}
                className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3"
              >
                {editingShortcutId === shortcut.id ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={shortcutPhrase}
                      onChange={e => setShortcutPhrase(e.target.value)}
                      placeholder="Trigger phrase"
                      className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={shortcutToolId}
                        onChange={e => setShortcutToolId(e.target.value)}
                        placeholder="Tool ID"
                        className="rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                      />
                      <input
                        type="text"
                        value={shortcutToolName}
                        onChange={e => setShortcutToolName(e.target.value)}
                        placeholder="Display name (optional)"
                        className="rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                      />
                    </div>
                    <textarea
                      value={shortcutParams}
                      onChange={e => setShortcutParams(e.target.value)}
                      placeholder="Parameters as JSON"
                      rows={2}
                      className="w-full rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none font-mono"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={shortcutDescription}
                        onChange={e => setShortcutDescription(e.target.value)}
                        placeholder="Description (optional)"
                        className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                      />
                      <button
                        type="button"
                        onClick={handleSaveEditShortcut}
                        disabled={!shortcutPhrase.trim() || !shortcutToolId.trim() || saving}
                        className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelEditShortcut}
                        className="rounded-md border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-medium text-slate-200">
                          "{shortcut.phrase}"
                        </span>
                        <span className="text-[10px] text-slate-500">→</span>
                        <span className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-amber-500/20 text-amber-300 font-mono">
                          {shortcut.toolName || shortcut.toolId}
                        </span>
                      </div>
                      {shortcut.description && (
                        <p className="mt-1 text-[11px] text-slate-400">{shortcut.description}</p>
                      )}
                      {shortcut.params && Object.keys(shortcut.params).length > 0 && (
                        <div className="mt-1.5 rounded bg-slate-950/50 px-2 py-1">
                          <pre className="text-[10px] text-slate-400 font-mono overflow-x-auto">
                            {JSON.stringify(shortcut.params, null, 2)}
                          </pre>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStartEditShortcut(shortcut)}
                        className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors"
                        title="Edit"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteShortcut(shortcut.id)}
                        disabled={saving}
                        className="p-1 rounded hover:bg-slate-700/50 text-slate-400 hover:text-rose-400 transition-colors disabled:opacity-50"
                        title="Delete"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderTasksTab = () => {
    if (tasksLoading) {
      return (
        <div className="flex items-center justify-center py-8 text-slate-400 text-xs">
          Loading tasks...
        </div>
      );
    }

    if (tasks.length === 0) {
      return (
        <div className="text-center py-8 text-slate-400 text-xs">
          No tasks configured. Create tasks in the Tasks page.
        </div>
      );
    }

    return (
      <div className="space-y-2">
        <div className="text-xs text-slate-400 mb-3">All scheduled and automated tasks.</div>
        {tasks.map((task: Task) => (
          <div key={task.id} className="rounded-lg border border-slate-800/70 bg-slate-900/70 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-200">{task.name}</span>
                  <span
                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${
                      task.status === 'active'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : task.status === 'paused'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-slate-500/20 text-slate-300'
                    }`}
                  >
                    {task.status}
                  </span>
                </div>
                {task.description && (
                  <p className="mt-1 text-[11px] text-slate-400 line-clamp-2">{task.description}</p>
                )}
                {task.nextRunAt && (
                  <p className="mt-1 text-[10px] text-slate-500">
                    Next run: {new Date(task.nextRunAt).toLocaleString()}
                  </p>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      headerContent={customHeader}
      maxWidth="xl"
      zIndex={100015}
      showCloseButton={false}
      variant="floating-window"
      overlayClassName="pointer-events-none"
      contentClassName="pointer-events-auto px-3 sm:px-4 py-3 sm:py-4"
      topOffset="80px"
    >
      <div className="space-y-3 text-xs sm:text-sm">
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
        <div className="max-h-[400px] overflow-y-auto">
          {activeTab === 'learnings' && renderLearningsTab()}
          {activeTab === 'facts' && renderFactsTab()}
          {activeTab === 'shortcuts' && renderShortcutsTab()}
          {activeTab === 'tasks' && renderTasksTab()}
        </div>
      </div>
    </Dialog>
  );
});
