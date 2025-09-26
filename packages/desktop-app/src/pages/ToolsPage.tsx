import React, { useEffect, useMemo, useState } from 'react';

import { Code, FileText, Globe, KeyRound, Shield, SlidersHorizontal, Terminal, Trash2, Zap } from 'lucide-react';

import { ActionConfig, BaseListItem, DetailPanel, FilterPill, ListSidebar, TabConfig, TwoPaneLayout } from '../components/layouts';
import { ImplementationTab } from '../components/tools/tabs/ImplementationTab';
import { InputParametersTab } from '../components/tools/tabs/InputParametersTab';
import { OutputStructureTab } from '../components/tools/tabs/OutputStructureTab';
import { ToolTestModal } from '../components/tools/ToolTestModal';
import {
  CustomToolType,
  ToolFormErrors,
  ToolFormState,
  ToolListItem,
  ToolMetaInfo,
} from '../components/tools/types';
import { FlexibleTabs } from '../components/universal/FlexibleTabs';
import { TabContent } from '../components/universal/TabContent';
import api from '../hooks/api';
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

type ToolFilter = 'all' | 'code' | 'browser' | 'terminal';
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// Extend ToolListItem to match BaseListItem interface
interface ExtendedToolListItem extends ToolListItem, Omit<BaseListItem, 'id' | 'name' | 'description'> {}

const getToolIcon = (tool: ToolListItem) => {
  if (tool.type === 'browser' || tool.category === 'Browser Automation' || tool.providerId?.includes('browser'))
    return <Globe className="w-5 h-5 text-green-600" aria-hidden="true" />;
  if (tool.category === 'Terminal' || tool.providerId?.includes('terminal'))
    return <Terminal className="w-5 h-5 text-green-600" aria-hidden="true" />;
  if (tool.providerId?.includes('google'))
    return <Globe className="w-5 h-5 text-blue-600" aria-hidden="true" />;
  if (tool.category === 'system')
    return <Shield className="w-5 h-5 text-purple-600" aria-hidden="true" />;
  if (tool.category === 'agent-builder')
    return <Zap className="w-5 h-5 text-yellow-600" aria-hidden="true" />;
  return <Code className="w-5 h-5 text-blue-600" aria-hidden="true" />;
};

const getProviderName = (tool: ToolListItem) => {
  if (tool.providerId?.includes('google')) return 'Google Workspace';
  if (tool.category === 'Browser Automation' || tool.providerId?.includes('browser'))
    return 'Browser';
  if (tool.category === 'Terminal' || tool.providerId?.includes('terminal'))
    return 'Terminal';
  if (tool.category === 'system') return 'System Tools';
  if (tool.category === 'agent-builder') return 'Agent Builder';
  return 'User Tool';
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
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);

  const loadAllTools = async () => {
    try {
      setLoading(true);
      setError(null);

      const data = await api.call({ method: 'GET', path: '/user/tools' });
      console.log(data)

      const builtinTools: ToolListItem[] = (data.tools || []).map(mapBuiltinTool);
      const customTools: ToolListItem[] = (data.customTools || []).map((entry: CustomToolApiModel) =>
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

    if (filter === 'code') {
      filtered = filtered.filter(tool =>
        (tool.type || 'code') === 'code' &&
        tool.category !== 'Browser Automation' &&
        tool.category !== 'Terminal' &&
        !tool.providerId?.includes('browser') &&
        !tool.providerId?.includes('terminal')
      );
    } else if (filter === 'browser') {
      filtered = filtered.filter(tool =>
        tool.type === 'browser' ||
        tool.category === 'Browser Automation' ||
        tool.providerId?.includes('browser')
      );
    } else if (filter === 'terminal') {
      filtered = filtered.filter(tool =>
        tool.category === 'Terminal' ||
        tool.providerId?.includes('terminal')
      );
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
    const code = tools.filter(tool =>
      (tool.type || 'code') === 'code' &&
      tool.category !== 'Browser Automation' &&
      tool.category !== 'Terminal' &&
      !tool.providerId?.includes('browser') &&
      !tool.providerId?.includes('terminal')
    ).length;
    const browser = tools.filter(tool =>
      tool.type === 'browser' ||
      tool.category === 'Browser Automation' ||
      tool.providerId?.includes('browser')
    ).length;
    const terminal = tools.filter(tool =>
      tool.category === 'Terminal' ||
      tool.providerId?.includes('terminal')
    ).length;
    return { all, code, browser, terminal };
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
      const path = isDraft
        ? '/user/tools'
        : `/user/tools/${selectedTool.id}`;
      const method = isDraft ? 'POST' : 'PUT';

      const data = await api.call({
        method,
        path,
        body: payload,
      });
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
      await api.call({
        method: 'DELETE',
        path: `/user/tools/${selectedTool.id}`,
      });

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
      // Use root agent to execute the tool instead of separate test endpoint
      const data = await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: selectedTool.id,
            arguments: payload
          }
        },
      });
      setTestResult(JSON.stringify(data, null, 2));
      setIsTesting(false);
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      setTestResult('Failed to execute test. Check the console for details.');
      setIsTesting(false);
    }
  };

  const handleTestTool = async (toolId: string) => {
    setIsTestModalOpen(true);
  };

  const handleExecuteToolFromModal = async (tool: any, parameters: Record<string, any>, browserProfileId?: string, terminalProfileId?: string) => {
    console.log('Executing tool:', tool.name, 'with params:', parameters, 'browser profile:', browserProfileId, 'terminal profile:', terminalProfileId);

    try {
      // Use root agent to execute the tool
      const body: any = {
        params: {
          name: tool.id,
          arguments: parameters
        }
      };

      // Add profile information if provided
      if (browserProfileId || terminalProfileId) {
        body.profiles = {};
        if (browserProfileId) body.profiles.browser = browserProfileId;
        if (terminalProfileId) body.profiles.terminal = terminalProfileId;
      }

      const data = await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body
      });

      return data;
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      throw testErr;
    }
  };

  // Filter pills configuration
  const filters: FilterPill[] = [
    { id: 'all', label: 'All Tools', count: counts.all },
    { id: 'code', label: 'Code', count: counts.code },
    { id: 'browser', label: 'Browser', count: counts.browser },
    { id: 'terminal', label: 'Terminal', count: counts.terminal },
  ];

  // Actions for detail panel
  const actions: ActionConfig[] = selectedTool ? [
    {
      id: 'delete',
      label: 'Delete',
      variant: 'destructive',
      icon: <Trash2 size={16} />,
      onClick: handleDelete,
      disabled: !selectedTool.isCustom && !selectedTool.isDraft
    },
    {
      id: 'test',
      label: isTesting ? 'Testing...' : 'Test Tool',
      variant: 'primary',
      loading: isTesting,
      onClick: () => handleTestTool(selectedTool.id)
    }
  ] : [];

  // Tool details component with full tabs functionality but no duplicate header
  const ToolDetailsContent = ({ item }: { item: ToolListItem }) => {
    const [activeTab, setActiveTab] = useState<'overview' | 'implementation' | 'input' | 'output' | 'security'>('overview');

    const isCodeTool = item.type !== 'browser';
    const hasImplementation = item.isCustom && !!item.toolCode;

    const tabs = useMemo(() => {
      const base = [
        { id: 'overview', name: 'Overview', icon: <FileText size={14} /> },
        {
          id: 'implementation',
          name: isCodeTool ? 'Implementation' : 'Workflow',
          icon: isCodeTool ? <Code size={14} /> : <Globe size={14} />,
        },
        { id: 'input', name: 'Input', icon: <SlidersHorizontal size={14} /> },
        { id: 'output', name: 'Output', icon: <SlidersHorizontal size={14} /> },
        { id: 'security', name: 'Security', icon: <KeyRound size={14} /> },
      ];

      if (!hasImplementation) {
        return base.filter(tab => tab.id !== 'implementation');
      }
      return base;
    }, [hasImplementation, isCodeTool]);

    // Overview section component (extracted from ToolDetailTabs)
    const OverviewSection = () => (
      <div className="p-8 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="md:col-span-2 space-y-3">
            <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
              {getToolIcon(item)}
              <span>{getProviderName(item)}</span>
            </div>
            <div className="text-sm text-neutral-600 dark:text-neutral-400">
              {item.description || 'No description provided yet. Add one so your teammates know what this tool does.'}
            </div>
          </div>
          <div className="space-y-3 text-sm text-neutral-600 dark:text-neutral-400">
            <div>
              <span className="font-semibold text-neutral-700 dark:text-neutral-200">Category:</span>{' '}
              {item.category || 'custom'}
            </div>
            {item.type && (
              <div>
                <span className="font-semibold text-neutral-700 dark:text-neutral-200">Type:</span>{' '}
                {item.type === 'browser' ? 'Browser Tool' : 'Code Tool'}
              </div>
            )}
          </div>
        </div>

        {testResult && (
          <div className="border-t border-neutral-200 dark:border-neutral-700 pt-6">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
              Test Results
            </h3>
            <div className="bg-neutral-100 dark:bg-neutral-800 rounded-lg p-4 text-sm font-mono text-neutral-800 dark:text-neutral-200 overflow-auto max-h-96">
              <pre className="whitespace-pre-wrap">{testResult}</pre>
            </div>
          </div>
        )}
      </div>
    );

    // Security section component
    const SecuritySection = () => {
      const securityNote = item.security || item.metadata?.security;
      return (
        <div className="p-8 space-y-6">
          {securityNote ? (
            <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4 text-sm text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">
              {securityNote}
            </div>
          ) : (
            <div className="text-center text-sm text-neutral-500 dark:text-neutral-400">
              No security guidance documented.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-neutral-500 dark:text-neutral-400">
            {item.metadata?.createdAt && (
              <div>
                <span className="font-semibold block text-neutral-600 dark:text-neutral-300">Created</span>
                <span>{new Date(item.metadata.createdAt).toLocaleString()}</span>
              </div>
            )}
            {item.metadata?.updatedAt && (
              <div>
                <span className="font-semibold block text-neutral-600 dark:text-neutral-300">Updated</span>
                <span>{new Date(item.metadata.updatedAt).toLocaleString()}</span>
              </div>
            )}
          </div>
        </div>
      );
    };

    return (
      <div className="flex-1 flex flex-col min-h-0">
        <FlexibleTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={tabId => setActiveTab(tabId as typeof activeTab)}
        />

        <TabContent className="flex-1 min-h-0 overflow-y-auto pt-6">
          {activeTab === 'overview' && <OverviewSection />}
          {activeTab === 'implementation' && hasImplementation && <ImplementationTab tool={item} />}
          {activeTab === 'input' && <InputParametersTab tool={item} />}
          {activeTab === 'output' && <OutputStructureTab tool={item} />}
          {activeTab === 'security' && <SecuritySection />}
        </TabContent>
      </div>
    );
  };

  // Tab configuration for detail panel
  const tabs: TabConfig[] = [
    {
      id: 'details',
      label: 'Tool Details',
      icon: <Code size={16} />,
      component: ToolDetailsContent
    }
  ];

  // Custom list item renderer - Memoized for performance
  const renderListItem = React.useCallback((item: ToolListItem, isSelected: boolean, onClick: () => void) => {
    const displayName = isSelected && formState ? formState.name || 'Untitled Tool' : item.name;
    const displayDescription = isSelected && formState ? formState.description : item.description;

    return (
      <div
        key={item.id}
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex items-start gap-3">
          <div
            className={`p-2 rounded-lg ${
              isSelected
                ? 'bg-white/15 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            {getToolIcon(item)}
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
  }, [formState]);

  return (
    <div className="h-full">
      <TwoPaneLayout>
        <ListSidebar
          title="Tools"
          description="Browse and test available tools for agents including browser automation and custom code"
          items={filteredTools}
          selectedId={selectedToolId}
          onSelect={setSelectedToolId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search tools..."
          filters={filters}
          activeFilter={filter}
          onFilterChange={(filterId) => setFilter(filterId as ToolFilter)}
          onCreateAction={handleCreateTool}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No tools match your filters"
          emptyStateDescription="Adjust search or filters to find tools"
          error={error}
          onRetry={loadAllTools}
        />

        <DetailPanel
          item={selectedTool}
          tabs={tabs}
          actions={actions}
          title={selectedTool?.name}
          subtitle={selectedTool ? getProviderName(selectedTool) : 'Tool information and testing'}
          emptyStateTitle="Select a tool to view details"
          emptyStateDescription="Choose a tool from the list to view details"
        />
      </TwoPaneLayout>

      {/* Test Tool Modal */}
      <ToolTestModal
        tool={selectedTool ? {
          id: selectedTool.id,
          name: selectedTool.name,
          description: selectedTool.description || '',
          category: selectedTool.category || 'custom',
          providerId: selectedTool.providerId || '',
          inputSchema: selectedTool.inputSchema
        } : null}
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
        onExecuteTool={handleExecuteToolFromModal}
      />
    </div>
  );
}
