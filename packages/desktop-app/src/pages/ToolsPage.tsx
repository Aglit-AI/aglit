import React, { useEffect, useMemo, useState } from 'react';

import { Code, Globe, Loader2, Plus, Search, Shield, Trash2, Zap } from 'lucide-react';

import { ToolDetailTabs } from '../components/tools/ToolDetailTabs';
import { ToolEditorTabs } from '../components/tools/ToolEditorTabs';
import {
  CustomToolType,
  ToolFormErrors,
  ToolFormState,
  ToolListItem,
  ToolMetaInfo,
} from '../components/tools/types';
import { GradientButton } from '../components/universal/GradientButton';
import { getApiUrl } from '../config/api';
import {
  CustomToolApiModel,
  createDraftTool,
  extractTestPayload,
  mapBuiltinTool,
  mapCustomTool,
  sortTools,
  toolToFormState,
  validateFormState,
} from './tools/utils';

type ToolFilter = 'all' | 'custom' | 'builtin' | 'code' | 'browser';
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const getToolIcon = (tool: ToolListItem) => {
  if (tool.isCustom) {
    return tool.type === 'browser' ? (
      <Globe className="w-5 h-5 text-green-600" aria-hidden="true" />
    ) : (
      <Code className="w-5 h-5 text-blue-600" aria-hidden="true" />
    );
  }
  if (tool.providerId?.includes('google'))
    return <Globe className="w-5 h-5 text-blue-600" aria-hidden="true" />;
  if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright'))
    return <Globe className="w-5 h-5 text-orange-600" aria-hidden="true" />;
  if (tool.category === 'system')
    return <Shield className="w-5 h-5 text-purple-600" aria-hidden="true" />;
  if (tool.category === 'agent-builder')
    return <Zap className="w-5 h-5 text-yellow-600" aria-hidden="true" />;
  return <Zap className="w-5 h-5 text-gray-600" aria-hidden="true" />;
};

const getProviderName = (tool: ToolListItem) => {
  if (tool.isCustom) return 'Custom Tool';
  if (tool.providerId?.includes('google')) return 'Google Workspace';
  if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright'))
    return 'Browser Automation';
  if (tool.category === 'system') return 'System Tools';
  if (tool.category === 'agent-builder') return 'Agent Builder';
  return 'Built-in Tool';
};

const buildSavePayload = (
  form: ToolFormState,
  inputSchema: any,
  outputSchema: any,
  testCases: any[] | undefined,
  maxTimeout: number | undefined,
  existingId?: string | null,
) => {
  const type: CustomToolType = form.type;
  const baseTool: any = {
    id: existingId || undefined,
    name: form.name.trim(),
    description: form.description.trim(),
    category: form.category.trim() || 'custom',
    security: form.security.trim(),
    inputSchema,
    outputSchema,
    type,
  };

  if (type === 'code') {
    baseTool.body = {
      kind: 'code' as const,
      code: form.code,
      language: form.language.trim() || 'typescript',
      documentation: form.setup.trim(),
      maxTimeout,
    };
  } else {
    baseTool.body = {
      kind: 'browser' as const,
      workflow: form.browserWorkflow.trim(),
      startUrl: form.browserStartUrl.trim() || undefined,
      documentation: form.setup.trim(),
    };
  }

  return {
    tool: baseTool,
    testCases: testCases || [],
  };
};

export function ToolsPage() {
  const [tools, setTools] = useState<ToolListItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ToolFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [formState, setFormState] = useState<ToolFormState | null>(null);
  const [initialFormState, setInitialFormState] = useState<ToolFormState | null>(null);
  const [currentMeta, setCurrentMeta] = useState<ToolMetaInfo | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<ToolFormErrors>({});
  const [testResult, setTestResult] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  const loadAllTools = async () => {
    try {
      setLoading(true);
      setError(null);

      const [builtinResponse, customResponse] = await Promise.all([
        fetch(getApiUrl('/user/tools')),
        fetch(getApiUrl('/user/tools/custom')),
      ]);

      if (!builtinResponse.ok) {
        throw new Error(`Builtin tools request failed (${builtinResponse.status})`);
      }
      if (!customResponse.ok) {
        throw new Error(`Custom tools request failed (${customResponse.status})`);
      }

      const builtinData = await builtinResponse.json();
      const customData = await customResponse.json();

      const builtinTools: ToolListItem[] = (builtinData.tools || []).map(mapBuiltinTool);
      const customTools: ToolListItem[] = (customData.tools || []).map((entry: CustomToolApiModel) =>
        mapCustomTool(entry),
      );

      const combined = [...customTools, ...builtinTools].sort(sortTools);

      setTools(combined);
      setLoading(false);

      setSelectedToolId(prev => {
        if (prev && combined.some(tool => tool.id === prev)) {
          return prev;
        }
        return combined.length > 0 ? combined[0].id : null;
      });
    } catch (loadError) {
      console.error('Failed to load tools:', loadError);
      setLoading(false);
      setError('Failed to load tools');
      setTools([]);
    }
  };

  useEffect(() => {
    loadAllTools();
  }, []);

  const selectedTool = useMemo(
    () => tools.find(tool => tool.id === selectedToolId) || null,
    [tools, selectedToolId],
  );

  useEffect(() => {
    if (!selectedTool) {
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      return;
    }

    if (selectedTool.isCustom || selectedTool.isDraft) {
      const { form, meta } = toolToFormState(selectedTool);
      setFormState(form);
      setInitialFormState(form);
      setCurrentMeta(meta);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      setSaveStatus('idle');
      setSaveError(null);
    } else {
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      setSaveStatus('idle');
      setSaveError(null);
    }
  }, [selectedTool]);

  useEffect(() => {
    if (saveStatus === 'saved') {
      const timeout = setTimeout(() => setSaveStatus('idle'), 2000);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [saveStatus]);

  const filteredTools = useMemo(() => {
    let filtered = [...tools];

    if (filter === 'custom') {
      filtered = filtered.filter(tool => tool.isCustom || tool.isDraft);
    } else if (filter === 'builtin') {
      filtered = filtered.filter(tool => !tool.isCustom && !tool.isDraft);
    } else if (filter === 'code') {
      filtered = filtered.filter(tool => (tool.type || 'code') === 'code');
    } else if (filter === 'browser') {
      filtered = filtered.filter(tool => tool.type === 'browser');
    }

    const query = searchQuery.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter(tool => {
        const haystack = [tool.name, tool.description, tool.category, tool.providerId, tool.security]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      });
    }

    return filtered;
  }, [tools, filter, searchQuery]);

  const counts = useMemo(() => {
    const all = tools.length;
    const custom = tools.filter(tool => tool.isCustom || tool.isDraft).length;
    const builtin = tools.filter(tool => !tool.isCustom && !tool.isDraft).length;
    const code = tools.filter(tool => (tool.type || 'code') === 'code').length;
    const browser = tools.filter(tool => tool.type === 'browser').length;
    return { all, custom, builtin, code, browser };
  }, [tools]);

  const hasChanges = useMemo(() => {
    if (!formState || !initialFormState) return false;
    return JSON.stringify(formState) !== JSON.stringify(initialFormState);
  }, [formState, initialFormState]);

  const handleFieldChange = <K extends keyof ToolFormState>(field: K, value: ToolFormState[K]) => {
    setFormState(prev => (prev ? { ...prev, [field]: value } : prev));
    setValidationErrors(prevErrors => {
      if (!prevErrors[field]) return prevErrors;
      const next = { ...prevErrors };
      delete next[field];
      return next;
    });
    if (saveStatus === 'error') {
      setSaveStatus('idle');
      setSaveError(null);
    }
  };

  const handleCreateTool = () => {
    const existingDraft = tools.find(tool => tool.isDraft);
    if (existingDraft) {
      setSelectedToolId(existingDraft.id);
      return;
    }

    const { tool, form, meta } = createDraftTool();
    setTools(prev => [tool, ...prev]);
    setSelectedToolId(tool.id);
    setFormState(form);
    setInitialFormState(form);
    setCurrentMeta(meta);
    setValidationErrors({});
    setSaveStatus('idle');
    setSaveError(null);
    setTestResult(null);
    setIsTesting(false);
  };

  const handleRevert = () => {
    if (!initialFormState) return;
    setFormState(initialFormState);
    setValidationErrors({});
    setSaveStatus('idle');
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!formState || !selectedTool || (!selectedTool.isCustom && !selectedTool.isDraft)) {
      return;
    }

    const { errors, inputSchema, outputSchema, testCases, maxTimeout } = validateFormState(formState);

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      setSaveStatus('error');
      setSaveError('Please correct the highlighted fields.');
      return;
    }

    const payload = buildSavePayload(
      formState,
      inputSchema,
      outputSchema,
      testCases,
      maxTimeout,
      selectedTool.isDraft ? null : selectedTool.id,
    );

    setSaveStatus('saving');
    setSaveError(null);

    try {
      const isDraft = Boolean(selectedTool.isDraft);
      const endpoint = isDraft
        ? getApiUrl('/user/tools/custom')
        : getApiUrl(`/user/tools/custom/${selectedTool.id}`);
      const method = isDraft ? 'POST' : 'PUT';

      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`Save failed with status ${response.status}`);
      }

      const data = await response.json();
      const savedTool = mapCustomTool(data.tool as CustomToolApiModel);

      setTools(prev => prev.map(tool => (tool.id === selectedTool.id ? savedTool : tool)).sort(sortTools));
      setSelectedToolId(savedTool.id);

      const { form, meta } = toolToFormState(savedTool);
      setFormState(form);
      setInitialFormState(form);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('saved');
      setSaveError(null);
    } catch (saveErr) {
      console.error('Failed to save tool:', saveErr);
      setSaveStatus('error');
      setSaveError('Failed to save tool. Please try again.');
    }
  };

  const handleDelete = async () => {
    if (!selectedTool) return;

    if (selectedTool.isDraft) {
      const remaining = tools.filter(tool => tool.id !== selectedTool.id);
      setTools(remaining);
      setSelectedToolId(remaining.length > 0 ? remaining[0].id : null);
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);
      return;
    }

    if (!selectedTool.isCustom) return;

    const confirmed = window.confirm('Delete this custom tool? This action cannot be undone.');
    if (!confirmed) return;

    try {
      const response = await fetch(getApiUrl(`/user/tools/custom/${selectedTool.id}`), {
        method: 'DELETE',
      });

      if (!response.ok) {
        throw new Error(`Delete failed with status ${response.status}`);
      }

      const remaining = tools.filter(tool => tool.id !== selectedTool.id);
      setTools(remaining);
      setSelectedToolId(remaining.length > 0 ? remaining[0].id : null);
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);
    } catch (deleteErr) {
      console.error('Failed to delete tool:', deleteErr);
      alert('Failed to delete custom tool');
    }
  };

  const handleRunTest = async () => {
    if (!formState || !selectedTool || selectedTool.isDraft) return;

    setIsTesting(true);
    setTestResult(null);

    try {
      const payload = extractTestPayload(formState);
      const response = await fetch(getApiUrl(`/user/tools/custom/${selectedTool.id}/test`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`Test failed with status ${response.status}`);
      }

      const data = await response.json();
      setTestResult(JSON.stringify(data, null, 2));
      setIsTesting(false);
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      setTestResult('Failed to execute test. Check the console for details.');
      setIsTesting(false);
    }
  };

  const handleReadOnlyTest = (_toolId: string) => {
    alert('To test this built-in tool, configure it in an agent and run it inside a conversation.');
  };

  const renderToolListItem = (tool: ToolListItem) => {
    const isSelected = selectedToolId === tool.id;
    const displayName = isSelected && formState ? formState.name || 'Untitled Tool' : tool.name;
    const displayDescription = isSelected && formState ? formState.description : tool.description;

    return (
      <div
        key={tool.id}
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={() => setSelectedToolId(tool.id)}
      >
        <div className="flex items-start gap-3">
          <div
            className={`p-2 rounded-lg ${
              isSelected
                ? 'bg-white/15 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            {getToolIcon(tool)}
          </div>
          <div className="flex-1 min-w-0">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {displayName}
            </div>
            <div
              className={`text-xs leading-relaxed line-clamp-2 ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {displayDescription || 'No description available'}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex min-h-0">
      <div
        className={
          'w-80 border-r border-primary-200/30 dark:border-primary-700/30 glass-light transition-all duration-300 h-full flex flex-col min-h-0'
        }
      >
        <div className="px-4 pt-8 pb-4 border-b border-primary-200/30 dark:border-primary-700/20">
          <div className="flex items-center">
            <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
              Tools
            </div>
            <GradientButton onClick={handleCreateTool} variant="subtle" className="ml-auto">
              <Plus size={16} /> Create
            </GradientButton>
          </div>
        </div>

        <div className="px-4 pt-4 pb-2">
          <div className="relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
            />
            <input
              type="text"
              placeholder="Search tools..."
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
            />
          </div>
        </div>

        <div className="px-4 pb-4">
          <div className="overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max">
              {[
                { id: 'all', label: 'All Tools', count: counts.all },
                { id: 'custom', label: 'Custom', count: counts.custom },
                { id: 'builtin', label: 'Built-in', count: counts.builtin },
                { id: 'code', label: 'Code', count: counts.code },
                { id: 'browser', label: 'Browser', count: counts.browser },
              ].map(pill => {
                const isActive = filter === (pill.id as ToolFilter);
                return (
                  <button
                    key={pill.id}
                    onClick={() => setFilter(pill.id as ToolFilter)}
                    className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                      isActive
                        ? 'sidebar-selected text-white shadow-sm'
                        : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-emerald-100 dark:hover:bg-emerald-800'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">{pill.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col">
          {loading ? (
            <div className="flex-1 flex items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
              <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Loading tools...
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-4">
              <div className="text-red-600 text-sm mb-2">{error}</div>
              <button
                onClick={loadAllTools}
                className="text-xs px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
              >
                Retry
              </button>
            </div>
          ) : filteredTools.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-center px-6">
              <div>
                <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                  No tools match your filters
                </div>
                <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                  Adjust search or filters, or create a new custom tool
                </div>
                <GradientButton onClick={handleCreateTool} variant="subtle" size="sm">
                  <Plus size={14} aria-hidden="true" /> Create Tool
                </GradientButton>
              </div>
            </div>
          ) : (
            <div className="space-y-2 overflow-y-auto flex-1 min-h-0 px-4 pb-6">
              {filteredTools.map(renderToolListItem)}
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 flex flex-col min-h-0">
        {selectedTool ? (
          selectedTool.isCustom || selectedTool.isDraft ? (
            formState && (
              <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-dark-surface-100">
                <div className="px-6 pt-6 pb-4 border-b border-neutral-200/60 dark:border-neutral-800/60">
                  <div className="flex flex-col gap-4">
                    <div>
                      <input
                    value={formState.name}
                    onChange={event => handleFieldChange('name', event.target.value)}
                    className={`w-full text-2xl font-semibold bg-transparent border-b border-transparent focus:border-sky-500 focus:outline-none text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 ${
                      validationErrors.name ? 'border-red-500 focus:border-red-500' : ''
                    }`}
                    placeholder="Untitled Tool"
                  />
                  {validationErrors.name && (
                    <p className="text-xs text-red-500 mt-1">{validationErrors.name}</p>
                  )}
                  <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                    {(selectedTool.isDraft ? 'Draft Tool' : 'Custom Tool') +
                      ' · ' +
                      (formState.type === 'browser' ? 'Browser Tool' : 'Code Tool')}
                  </div>
                </div>
                    <div>
                      <textarea
                        value={formState.description}
                        onChange={event => handleFieldChange('description', event.target.value)}
                        className={`w-full bg-transparent border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 text-sm text-neutral-700 dark:text-neutral-200 placeholder-neutral-400 dark:placeholder-neutral-500 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/40 transition-colors min-h-[80px] ${
                          validationErrors.description ? 'border-red-500 focus:border-red-500 focus:ring-red-500/40' : ''
                        }`}
                        placeholder="Describe what this tool does and how to use it..."
                      />
                      {validationErrors.description && (
                        <p className="text-xs text-red-500 mt-1">{validationErrors.description}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-neutral-500 dark:text-neutral-400">
                        {(selectedTool.isDraft ? 'Draft Tool' : 'Custom Tool') +
                          ' · ' +
                          (formState.type === 'browser' ? 'Browser Tool' : 'Code Tool')}
                      </div>

                      <div className="flex items-center gap-2">
                        {saveStatus === 'error' && saveError && (
                          <span className="text-xs text-red-500 mr-2">{saveError}</span>
                        )}
                        {saveStatus === 'saved' && (
                          <span className="text-xs text-emerald-500 mr-2">Saved</span>
                        )}
                        <GradientButton
                          onClick={handleSave}
                          disabled={!hasChanges || saveStatus === 'saving'}
                          size="sm"
                        >
                          {saveStatus === 'saving' ? 'Saving...' : 'Save'}
                        </GradientButton>
                        <button
                          onClick={handleRevert}
                          disabled={!hasChanges}
                          className="px-3 py-2 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 rounded-lg transition-colors text-sm"
                        >
                          Revert
                        </button>
                        <button
                          onClick={handleDelete}
                          className="px-3 py-2 bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg transition-colors text-sm"
                        >
                          <Trash2 size={14} /> Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <ToolEditorTabs
                  formState={formState}
                  errors={validationErrors}
                  onFieldChange={handleFieldChange}
                  meta={currentMeta}
                  onRunTest={handleRunTest}
                  isTesting={isTesting}
                  testResult={testResult}
                  canRunTest={!selectedTool.isDraft}
                />
              </div>
            )
          ) : (
            <ToolDetailTabs
              tool={selectedTool}
              getToolIcon={getToolIcon}
              getProviderName={getProviderName}
              onTestTool={handleReadOnlyTest}
              onDeleteTool={() => {}}
            />
          )
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                Select a tool to view or edit details
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                Create a custom tool or choose one from the list
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
