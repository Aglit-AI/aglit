import React, { useEffect, useMemo, useState } from 'react';

import { Code, Edit, FileText, Globe, History, Play, Settings, Shield, SlidersHorizontal, Sparkles, Terminal, Trash2, Zap } from 'lucide-react';

import { ActionConfig, BaseListItem, DetailPanel, FilterPill, FooterAction, ListSidebar, PageFooter, TabConfig, TwoPaneLayout } from '../../components/layouts';
import { EnhanceModal } from '../../components/universal/EnhanceModal';
import { ImplementationTab } from '../../components/tools/tabs/ImplementationTab';
import { InputParametersTab } from '../../components/tools/tabs/InputParametersTab';
import { InputSchemaEditorTab } from '../../components/tools/tabs/InputSchemaEditorTab';
import { OutputSchemaEditorTab } from '../../components/tools/tabs/OutputSchemaEditorTab';
import { OutputStructureTab } from '../../components/tools/tabs/OutputStructureTab';
import { SetupTab } from '../../components/tools/tabs/SetupTab';
import { VersionsTab } from '../../components/tools/tabs/VersionsTab';
import { ToolTestModal } from '../../components/tools/ToolTestModal';
import { ToolProvidersModal } from '../../components/tools/ToolProvidersModal';
import {
  CustomToolType,
  ToolFormErrors,
  ToolFormState,
  ToolListItem,
  ToolMetaInfo,
} from '../../components/tools/types';
import api from '../../hooks/api';
import {
  CustomToolApiModel,
  createDraftTool,
  extractTestPayload,
  mapBuiltinTool,
  mapCustomTool,
  sortTools,
  toolToFormState,
  validateFormState,
} from './utils';

type ToolFilter = string;
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// Extend ToolListItem to match BaseListItem interface
type ExtendedToolListItem = ToolListItem & Omit<BaseListItem, 'id' | 'name' | 'description'> & {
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
  if (tool.type === 'browser' || tool.categories?.includes('Browser') || tool.providerId?.includes('browser'))
    return <Globe className="w-5 h-5 text-green-600" aria-hidden="true" />;
  if (tool.categories?.includes('Terminal') || tool.providerId?.includes('terminal'))
    return <Terminal className="w-5 h-5 text-green-600" aria-hidden="true" />;
  if (tool.providerId?.includes('google'))
    return <Globe className="w-5 h-5 text-blue-600" aria-hidden="true" />;
  if (tool.categories?.includes('System'))
    return <Shield className="w-5 h-5 text-purple-600" aria-hidden="true" />;
  if (tool.categories?.includes('Agent'))
    return <Zap className="w-5 h-5 text-yellow-600" aria-hidden="true" />;
  return <Code className="w-5 h-5 text-blue-600" aria-hidden="true" />;
};

const getProviderName = (tool: ToolListItem) => {
  // Return the first category, or a reasonable default
  return tool.categories?.[0] || 'Uncategorized';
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
    categories: [form.category.trim() || 'custom'],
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
  const [isMcpSettingsOpen, setIsMcpSettingsOpen] = useState(false);
  const [showEnhanceModal, setShowEnhanceModal] = useState(false);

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
      category: selectedTool.categories?.[0] || '',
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

    // Filter by category if not 'all'
    if (filter !== 'all') {
      filtered = filtered.filter(tool =>
        tool.categories?.includes(filter) || getProviderName(tool) === filter
      );
    }

    const query = searchQuery.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter(tool => {
        const haystack = [tool.name, tool.description, tool.categories?.join(' '), tool.providerId]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      });
    }

    return filtered;
  }, [tools, filter, searchQuery]);

  const categoriesAndCounts = useMemo(() => {
    // Collect all unique categories from tools
    const categorySet = new Set<string>();
    const categoryCounts: Record<string, number> = {};

    tools.forEach(tool => {
      const providerName = getProviderName(tool);
      categorySet.add(providerName);
      categoryCounts[providerName] = (categoryCounts[providerName] || 0) + 1;
    });

    // Convert to sorted array with 'All' first
    const categories = ['all', ...Array.from(categorySet).sort()];

    // Create counts object with 'all' count
    const counts = { all: tools.length, ...categoryCounts };

    return { categories, counts };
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
    detailsFormData.category !== (selectedTool.categories?.[0] || '')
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
      category: selectedTool.categories?.[0] || '',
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

  const handleMcpSettings = () => {
    setIsMcpSettingsOpen(true);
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

  // Filter pills configuration - dynamically generated from available categories
  const filters: FilterPill[] = categoriesAndCounts.categories.map(categoryId => ({
    id: categoryId,
    label: categoryId === 'all' ? 'All' : categoryId,
    count: categoriesAndCounts.counts[categoryId] || 0,
  }));

  // Actions for detail panel
  const actions: ActionConfig[] = selectedTool ? [
    {
      id: 'enhance',
      label: 'Enhance',
      variant: 'secondary',
      icon: <Sparkles size={16} />,
      onClick: () => setShowEnhanceModal(true),
      disabled: selectedTool.isDefault
    }
  ] : [];

  // Footer actions configuration
  const isAnySaving = saveStatus === 'saving' || detailsSaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = selectedTool ? [
    {
      id: 'play',
      label: isTesting ? 'Testing...' : 'Play',
      variant: 'primary',
      icon: <Play size={16} />,
      loading: isTesting,
      onClick: () => handleTestTool(selectedTool.id)
    },
    {
      id: 'revert',
      label: 'Revert',
      variant: 'secondary',
      onClick: () => { handleCombinedRevert(); },
      disabled: !hasAnyUnsavedChanges || isAnySaving
    },
    {
      id: 'enhance',
      label: 'Enhance',
      variant: 'secondary',
      onClick: () => setShowEnhanceModal(true),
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
  ), []); // Remove detailsFormData dependency to prevent re-creation on every state change

  const ImplementationTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <ImplementationTab tool={item} />
  ), []);

  const InputTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <InputParametersTab tool={item} />
  ), []);

  const OutputTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <OutputStructureTab tool={item} />
  ), []);

  const SetupTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <SetupTab tool={item} />
  ), []);

  const VersionsTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <VersionsTab tool={item} />
  ), []);

  const InputSchemaEditorTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <InputSchemaEditorTab
      formState={formState}
      onFormChange={handleFieldChange}
    />
  ), [formState, handleFieldChange]);

  const OutputSchemaEditorTabWrapper = React.useCallback(({ item }: { item: ExtendedToolListItem }) => (
    <OutputSchemaEditorTab
      formState={formState}
      onFormChange={handleFieldChange}
    />
  ), [formState, handleFieldChange]);

  // Tab configuration for detail panel (like AgentsPage)
  const tabs: TabConfig[] = useMemo(() => {
    if (!selectedTool) return [];

    const tabs = [
      {
        id: 'details',
        label: 'Details',
        icon: <FileText size={16} />,
        component: DetailsTabWrapper
      },
      {
        id: 'setup',
        label: 'Setup',
        icon: <Settings size={16} />,
        component: SetupTabWrapper
      }
    ];

    // Add versions tab for custom tools
    if (selectedTool.isCustom) {
      tabs.push({
        id: 'versions',
        label: 'Versions',
        icon: <History size={16} />,
        component: VersionsTabWrapper
      });
    }

    // Add schema editor tabs for custom tools only (before implementation)
    if (selectedTool.isCustom && formState) {
      tabs.push(
        {
          id: 'input-editor',
          label: 'Edit Input Schema',
          icon: <Edit size={16} />,
          component: InputSchemaEditorTabWrapper
        },
        {
          id: 'output-editor',
          label: 'Edit Output Schema',
          icon: <Edit size={16} />,
          component: OutputSchemaEditorTabWrapper
        }
      );
    }

    // Add remaining tabs
    tabs.push(
      {
        id: 'implementation',
        label: 'Implementation',
        icon: <Code size={16} />,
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
      }
    );

    return tabs;
  }, [selectedTool, formState, DetailsTabWrapper, SetupTabWrapper, VersionsTabWrapper, ImplementationTabWrapper, InputTabWrapper, OutputTabWrapper, InputSchemaEditorTabWrapper, OutputSchemaEditorTabWrapper]);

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

  // Header actions for the sidebar (MCP settings gear icon)
  const headerActions = (
    <button
      type="button"
      onClick={handleMcpSettings}
      className="p-1 text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors"
      title="MCP Server Settings"
    >
      <Settings size={16} />
    </button>
  );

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
          headerActions={headerActions}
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
          category: selectedTool.categories?.[0] || 'custom',
          providerId: selectedTool.providerId || '',
          inputSchema: selectedTool.inputSchema
        } : null}
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
        onExecuteTool={handleExecuteToolFromModal}
      />

      {/* Tool Providers Modal */}
      <ToolProvidersModal
        isOpen={isMcpSettingsOpen}
        onClose={() => setIsMcpSettingsOpen(false)}
      />

      {/* Enhance Modal */}
      {selectedTool && (
        <EnhanceModal
          isOpen={showEnhanceModal}
          onClose={() => setShowEnhanceModal(false)}
          itemType="tool"
          itemId={selectedTool.id}
          itemName={selectedTool.name}
        />
      )}
    </div>
  );
}
