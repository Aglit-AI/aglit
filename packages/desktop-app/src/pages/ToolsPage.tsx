import React, { useEffect, useMemo, useState } from 'react';

import { Code, FileText, Globe, KeyRound, Shield, SlidersHorizontal, Terminal, Trash2, Zap } from 'lucide-react';

import { ActionConfig, BaseListItem, DetailPanel, FilterPill, FooterAction, ListSidebar, PageFooter, TabConfig, TwoPaneLayout } from '../components/layouts';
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
interface ExtendedToolListItem extends ToolListItem, Omit<BaseListItem, 'id' | 'name' | 'description'> {
  createdAt: string;
  isActive?: boolean;
  isCustom?: boolean;
  isDefault?: boolean;
  shortDescription?: string;
  tags?: Array<{
    id: string;
    name: string;
    color?: string;
  }>;
}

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
  const [tools, setTools] = useState<ExtendedToolListItem[]>([]);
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

  // Details form state (similar to AgentsPage)
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState({
    name: '',
    shortDescription: '',
    description: '',
    category: '',
  });

  const loadAllTools = async () => {
    try {
      setLoading(true);
      setError(null);

      const data: any = await api.call({ method: 'GET', path: '/user/tools' });
      console.log(data)

      const builtinTools: ExtendedToolListItem[] = (data.tools || []).map((tool: any) => ({
        ...mapBuiltinTool(tool),
        createdAt: new Date().toISOString(),
        isActive: false,
        isCustom: false,
        isDefault: true, // Built-in tools are default tools
        tags: []
      }));
      const customTools: ExtendedToolListItem[] = (data.customTools || []).map((entry: CustomToolApiModel) => ({
        ...mapCustomTool(entry),
        createdAt: entry.createdAt || new Date().toISOString(),
        isActive: false,
        isCustom: true,
        isDefault: false, // Custom tools are not default
        tags: []
      }));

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
      setDetailsFormData({
        name: '',
        shortDescription: '',
        description: '',
        category: '',
      });
      setDetailsSaveStatus('idle');
      return;
    }

    // Initialize details form data
    setDetailsFormData({
      name: selectedTool.name || '',
      shortDescription: selectedTool.shortDescription || '',
      description: selectedTool.description || '',
      category: selectedTool.category || '',
    });
    setDetailsSaveStatus('idle');

    if (selectedTool.isCustom) {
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

  // Check if details form has changes (similar to AgentsPage)
  const hasDetailsChanges = selectedTool && (
    detailsFormData.name !== (selectedTool.name || '') ||
    detailsFormData.shortDescription !== (selectedTool.shortDescription || '') ||
    detailsFormData.description !== (selectedTool.description || '') ||
    detailsFormData.category !== (selectedTool.category || '')
  );

  // Combined unsaved changes state
  const hasAnyUnsavedChanges = hasChanges || hasDetailsChanges || detailsSaveStatus === 'saving';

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
    const { tool, form, meta } = createDraftTool();
    const extendedTool: ExtendedToolListItem = {
      ...tool,
      createdAt: new Date().toISOString(),
      isActive: false,
      isCustom: true, // New tools are custom tools
      isDefault: false, // New tools are not default
      tags: []
    };
    setTools(prev => [extendedTool, ...prev]);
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
    if (!formState || !selectedTool || !selectedTool.isCustom) {
      return;
    }

    const { errors, inputSchema, outputSchema, testCases, maxTimeout } = validateFormState(formState);

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      setSaveStatus('error');
      setSaveError('Please correct the highlighted fields.');
      return;
    }

    // For existing tools, update them; for new tools without an ID, create them
    const isNewTool = !selectedTool.id || selectedTool.id.startsWith('draft-');

    const payload = buildSavePayload(
      formState,
      inputSchema,
      outputSchema,
      testCases,
      maxTimeout,
      isNewTool ? null : selectedTool.id,
    );

    setSaveStatus('saving');
    setSaveError(null);

    try {
      const path = isNewTool
        ? '/user/tools'
        : `/user/tools/${selectedTool.id}`;
      const method = isNewTool ? 'POST' : 'PUT';

      const data: any = await api.call({
        method,
        path,
        body: payload,
      });
      const savedTool = mapCustomTool(data.tool as CustomToolApiModel);
      const extendedSavedTool: ExtendedToolListItem = {
        ...savedTool,
        createdAt: data.tool?.createdAt || new Date().toISOString(),
        isActive: false,
        isCustom: true,
        isDefault: false, // Saved custom tools are not default
        tags: []
      };

      setTools(prev => prev.map(tool => (tool.id === selectedTool.id ? extendedSavedTool : tool)).sort(sortTools));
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
    if (!selectedTool || !selectedTool.isCustom) return;

    const confirmed = window.confirm('Delete this custom tool? This action cannot be undone.');
    if (!confirmed) return;

    try {
      // Only call API if the tool has been saved (has a real ID)
      if (selectedTool.id && !selectedTool.id.startsWith('draft-')) {
        await api.call({
          method: 'DELETE',
          path: `/user/tools/${selectedTool.id}`,
        });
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
    if (!formState || !selectedTool || !selectedTool.id || selectedTool.id.startsWith('draft-')) return;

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

  // Details save and revert functions (similar to AgentsPage)
  const handleDetailsSave = async () => {
    if (!selectedTool) return;
    setDetailsSaveStatus('saving');

    try {
      // For now, just update local state - in a real implementation, this would save to backend
      console.log('Saving tool details:', detailsFormData);

      setDetailsSaveStatus('saved');
      setTimeout(() => setDetailsSaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save details:', e);
      setDetailsSaveStatus('idle');
    }
  };

  const handleDetailsRevert = () => {
    if (!selectedTool) return;
    setDetailsFormData({
      name: selectedTool.name || '',
      shortDescription: selectedTool.shortDescription || '',
      description: selectedTool.description || '',
      category: selectedTool.category || '',
    });
    setDetailsSaveStatus('idle');
  };

  const handleCombinedSave = async () => {
    // Save details if there are changes
    if (hasDetailsChanges) {
      await handleDetailsSave();
    }

    // Save tools if there are changes
    if (hasChanges) {
      await handleSave();
    }
  };

  const handleCombinedRevert = async () => {
    // Revert details if there are changes
    if (hasDetailsChanges) {
      handleDetailsRevert();
    }

    // Revert tools if there are changes
    if (hasChanges) {
      handleRevert();
    }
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
    { id: 'all', label: 'All', count: counts.all },
    { id: 'code', label: 'Code', count: counts.code },
    { id: 'browser', label: 'Browser', count: counts.browser },
    { id: 'terminal', label: 'Terminal', count: counts.terminal },
  ];

  // Actions for detail panel
  const actions: ActionConfig[] = selectedTool ? [
    {
      id: 'delete',
      label: 'Delete',
      variant: 'secondary',
      icon: <Trash2 size={16} />,
      onClick: handleDelete,
      disabled: !selectedTool.isCustom
    },
    {
      id: 'test',
      label: isTesting ? 'Testing...' : 'Test Tool',
      variant: 'primary',
      loading: isTesting,
      onClick: () => handleTestTool(selectedTool.id)
    }
  ] : [];

  // Footer actions configuration
  const isAnySaving = saveStatus === 'saving' || detailsSaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = selectedTool ? [
    {
      id: 'revert',
      label: 'Revert',
      variant: 'secondary',
      onClick: () => { handleCombinedRevert(); },
      disabled: !hasAnyUnsavedChanges || isAnySaving
    },
    {
      id: 'delete',
      label: 'Delete',
      variant: 'danger',
      onClick: () => { handleDelete(); },
      disabled: selectedTool.isDefault || isAnySaving
    }
  ] : [];

  const rightFooterActions: FooterAction[] = selectedTool ? [
    {
      id: 'save',
      label: 'Save Changes',
      variant: 'primary',
      onClick: () => { handleCombinedSave(); },
      disabled: !hasAnyUnsavedChanges || selectedTool.isDefault,
      loading: isAnySaving
    }
  ] : [];

  // Tab wrapper components (like AgentsPage)
  const DetailsTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-2xl mx-auto py-8 px-8 space-y-8">
        {/* Tool Name */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Tool Name</h4>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
            Display name for this tool
          </p>
          <input
            type="text"
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
            value={detailsFormData.name}
            onChange={(e) => setDetailsFormData(prev => ({ ...prev, name: e.target.value }))}
            disabled={item.isDefault}
            placeholder="Enter tool name..."
          />
        </div>

        {/* Short Description */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Short Description</h4>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
            Brief summary shown in the tool list and header
          </p>
          <input
            type="text"
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
            value={detailsFormData.shortDescription}
            onChange={(e) => setDetailsFormData(prev => ({ ...prev, shortDescription: e.target.value }))}
            disabled={item.isDefault}
            placeholder="Brief tool summary..."
          />
        </div>

        {/* Description */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Description</h4>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
            Detailed description of how this tool works - this is how the tool will be described to the LLM
          </p>
          <textarea
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed resize-none"
            value={detailsFormData.description}
            onChange={(e) => setDetailsFormData(prev => ({ ...prev, description: e.target.value }))}
            disabled={item.isDefault}
            rows={4}
            placeholder="Detailed description for the LLM..."
          />
        </div>

        {/* Category */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Category</h4>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
            Tool category for organization and filtering
          </p>
          <input
            type="text"
            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
            value={detailsFormData.category}
            onChange={(e) => setDetailsFormData(prev => ({ ...prev, category: e.target.value }))}
            disabled={item.isDefault}
            placeholder="e.g., Browser Automation, File Operations..."
          />
        </div>
      </div>
    </div>
  ), [detailsFormData]);

  const ImplementationTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <ImplementationTab tool={item} />
  ), []);

  const InputTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <InputParametersTab tool={item} />
  ), []);

  const OutputTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <OutputStructureTab tool={item} />
  ), []);

  const SecurityTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => {
    const securityNote = item.security || item.metadata?.security;
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-8 px-8 space-y-6">
          <div className="space-y-3">
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              Security Configuration
            </h3>
            {securityNote ? (
              <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4 text-sm text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">
                {securityNote}
              </div>
            ) : (
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                No specific security configuration for this tool.
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }, []);

  // Tab configuration for detail panel (like AgentsPage)
  const tabs: TabConfig[] = useMemo(() => {
    if (!selectedTool) return [];

    const isCodeTool = selectedTool.type !== 'browser';
    const hasImplementation = selectedTool.isCustom && !!selectedTool.toolCode;

    const baseTabs = [
      {
        id: 'details',
        label: 'Details',
        icon: <FileText size={16} />,
        component: DetailsTabWrapper
      },
      {
        id: 'implementation',
        label: isCodeTool ? 'Implementation' : 'Workflow',
        icon: isCodeTool ? <Code size={16} /> : <Globe size={16} />,
        component: ImplementationTabWrapper
      },
      {
        id: 'input',
        label: 'Input',
        icon: <SlidersHorizontal size={16} />,
        component: InputTabWrapper
      },
      {
        id: 'output',
        label: 'Output',
        icon: <SlidersHorizontal size={16} />,
        component: OutputTabWrapper
      },
      {
        id: 'security',
        label: 'Security',
        icon: <KeyRound size={16} />,
        component: SecurityTabWrapper
      }
    ];

    // Filter out implementation tab if there's no implementation
    if (!hasImplementation) {
      return baseTabs.filter(tab => tab.id !== 'implementation');
    }

    return baseTabs;
  }, [selectedTool, DetailsTabWrapper, ImplementationTabWrapper, InputTabWrapper, OutputTabWrapper, SecurityTabWrapper]);

  // Custom list item renderer - Memoized for performance
  const renderListItem = React.useCallback((item: ExtendedToolListItem, isSelected: boolean, onClick: () => void) => {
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
        />

        {/* Detail panel with footer */}
        <div className="flex-1 flex flex-col min-h-0">
          <DetailPanel
            key={selectedTool?.id} // Force re-render when tool changes
            item={selectedTool}
            tabs={tabs}
            actions={actions}
            title={selectedTool?.name}
            subtitle={selectedTool?.shortDescription || selectedTool?.description || 'Tool information and testing'}
            emptyStateTitle="Select a tool to view details"
            emptyStateDescription="Choose a tool from the list to view details"
          />

          {/* Fixed footer - only render if there are actions */}
          {(leftFooterActions.length > 0 || rightFooterActions.length > 0) && (
            <div className="h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
              <PageFooter
                leftActions={leftFooterActions}
                rightActions={rightFooterActions}
                className="h-full"
              />
            </div>
          )}
        </div>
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
