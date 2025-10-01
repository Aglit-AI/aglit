import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Code, Copy, FileText, Globe, History, Play, Plus, Search, Settings, Shield, SlidersHorizontal, Sparkles, Terminal, Trash2, Zap } from 'lucide-react';

import { ActionConfig, BaseListItem, DetailPanel, FilterPill, FilterPills, FooterAction, ListSidebar, PageFooter, TabConfig, TwoPaneLayout } from '../../components/layouts';
import { GradientButton } from '../../components/universal/GradientButton';
import { ImplementationTab } from '../../components/tools/tabs/ImplementationTab';
import { InputParametersTab } from '../../components/tools/tabs/InputParametersTab';
import { OutputStructureTab } from '../../components/tools/tabs/OutputStructureTab';
import { SetupTab } from '../../components/tools/tabs/SetupTab';
import { VersionsTab } from '../../components/tools/tabs/VersionsTab';
import { ToolProvidersModal } from '../../components/tools/ToolProvidersModal';
import { ToolTestModal } from '../../components/tools/ToolTestModal';
import {
  CustomToolType,
  ToolFormErrors,
  ToolFormState,
  ToolListItem,
  ToolMetaInfo,
} from '../../components/tools/types';
import { EnhanceModal } from '../../components/universal/EnhanceModal';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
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

type DetailsFormData = {
  name: string;
  shortDescription: string;
  description: string;
  category: string;
};

type ToolFieldChangeHandler = <K extends keyof ToolFormState>(field: K, value: ToolFormState[K]) => void;

interface DetailsTabContentProps {
  item: ExtendedToolListItem;
  detailsFormData: DetailsFormData;
  onDetailsChange: React.Dispatch<React.SetStateAction<DetailsFormData>>;
  formState?: ToolFormState | null;
  onFormChange?: ToolFieldChangeHandler;
}

const DetailsTabContent = ({
  item,
  detailsFormData,
  onDetailsChange,
  formState,
  onFormChange,
}: DetailsTabContentProps) => {
  const syncFieldChange = useCallback(
    (field: keyof DetailsFormData, value: string) => {
      onDetailsChange(prev => ({ ...prev, [field]: value }));

      if (!onFormChange || !formState || !item.isCustom) return;

      if (field === 'name' || field === 'description' || field === 'category') {
        onFormChange(field as keyof ToolFormState, value as ToolFormState[keyof ToolFormState]);
      }
    },
    [onDetailsChange, onFormChange, formState, item.isCustom],
  );

  return (
  <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
    <div className="max-w-2xl mx-auto py-6 sm:py-8 space-y-6 sm:space-y-8">
      {/* Tool Name */}
      <div className="mb-6">
        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
          Tool Name <span className="text-red-500">*</span>
        </h4>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
          Display name for this tool (required)
        </p>
        <input
          type="text"
          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
          value={detailsFormData.name}
          onChange={(e) => syncFieldChange('name', e.target.value)}
          disabled={item.isDefault}
          placeholder="Enter tool name..."
          required
        />
      </div>

      {/* Short Description */}
      <div className="mb-6">
        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Short Description</h4>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
          Brief summary shown in the tool list and header (optional)
        </p>
        <input
          type="text"
          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
          value={detailsFormData.shortDescription}
          onChange={(e) => syncFieldChange('shortDescription', e.target.value)}
          disabled={item.isDefault}
          placeholder="Brief tool summary..."
        />
      </div>

      {/* Description */}
      <div className="mb-6">
        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
          Description <span className="text-red-500">*</span>
        </h4>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
          Detailed description of how this tool works - this is how the tool will be described to the LLM (required)
        </p>
        <textarea
          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed resize-none"
          value={detailsFormData.description}
          onChange={(e) => syncFieldChange('description', e.target.value)}
          disabled={item.isDefault}
          rows={4}
          placeholder="Detailed description for the LLM..."
          required
        />
      </div>

      {/* Category */}
      <div className="mb-6">
        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
          Category <span className="text-red-500">*</span>
        </h4>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
          Tool category for organization and filtering (required)
        </p>
        <input
          type="text"
          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed"
          value={detailsFormData.category}
          onChange={(e) => syncFieldChange('category', e.target.value)}
          disabled={item.isDefault}
          placeholder="e.g., Browser Automation, File Operations..."
          required
        />
      </div>
    </div>
  </div>
  );
};

const ImplementationTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <ImplementationTab tool={item} formState={formState} onFormChange={onFormChange} />
));
ImplementationTabContent.displayName = 'ImplementationTabContent';

const SetupTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <SetupTab tool={item} formState={formState} onFormChange={onFormChange} />
));
SetupTabContent.displayName = 'SetupTabContent';

interface SchemaTabContentProps {
  item: ExtendedToolListItem;
  formState: ToolFormState | null;
  onFormChange: ToolFieldChangeHandler;
}

const InputTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <InputParametersTab tool={item} formState={formState} onFormChange={onFormChange} />
));
InputTabContent.displayName = 'InputTabContent';

const OutputTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <OutputStructureTab tool={item} formState={formState} onFormChange={onFormChange} />
));
OutputTabContent.displayName = 'OutputTabContent';

const VersionsTabContent = React.memo(({ item }: { item: ExtendedToolListItem }) => (
  <VersionsTab tool={item} />
));
VersionsTabContent.displayName = 'VersionsTabContent';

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
  const toast = useToast();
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
  const [detailsFormData, setDetailsFormData] = useState<DetailsFormData>({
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
      if (filter === 'custom') {
        // Special filter for custom tools
        filtered = filtered.filter(tool => tool.isCustom);
      } else {
        filtered = filtered.filter(tool =>
          tool.categories?.includes(filter) || getProviderName(tool) === filter
        );
      }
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

  // Group filtered tools by category
  const groupedTools = useMemo(() => {
    const groups: Record<string, ExtendedToolListItem[]> = {};

    filteredTools.forEach(tool => {
      const category = getProviderName(tool);
      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(tool);
    });

    // Sort categories: Custom first, then alphabetical
    const sortedCategories = Object.keys(groups).sort((a, b) => {
      if (a === 'Custom') return -1;
      if (b === 'Custom') return 1;
      return a.localeCompare(b);
    });

    return { groups, sortedCategories };
  }, [filteredTools]);

  const categoriesAndCounts = useMemo(() => {
    // Collect all unique categories from tools
    const categorySet = new Set<string>();
    const categoryCounts: Record<string, number> = {};

    // Count custom tools
    const customCount = tools.filter(tool => tool.isCustom).length;

    tools.forEach(tool => {
      const providerName = getProviderName(tool);
      categorySet.add(providerName);
      categoryCounts[providerName] = (categoryCounts[providerName] || 0) + 1;
    });

    // Remove 'custom' from categorySet if it exists to avoid duplicates
    categorySet.delete('custom');

    // Convert to sorted array with 'All' first, then 'Custom', then the rest
    const categories = ['all', 'custom', ...Array.from(categorySet).sort()];

    // Create counts object with 'all' and 'custom' counts
    const counts = { all: tools.length, custom: customCount, ...categoryCounts };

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

  const handleFieldChange: ToolFieldChangeHandler = useCallback(
    (field, value) => {
      setFormState(prev => (prev ? { ...prev, [field]: value } : prev));
      setValidationErrors(prevErrors => {
        if (!prevErrors[field]) return prevErrors;
        const next = { ...prevErrors };
        delete next[field];
        return next;
      });
      setSaveStatus(prevStatus => {
        if (prevStatus === 'error') {
          setSaveError(null);
          return 'idle';
        }
        return prevStatus;
      });
    },
    [setFormState, setValidationErrors, setSaveError]
  );

  const handleCreateTool = async () => {
    // Create a new tool immediately with default values - no more drafts!
    const { form } = createDraftTool();

    const payload = buildSavePayload(
      form,
      { type: 'object', properties: {}, required: [] }, // Empty input schema
      { type: 'object', properties: {}, required: [] }, // Empty output schema
      [], // No test cases yet
      undefined, // No timeout yet
      null // No existing ID
    );

    try {
      // Immediately save to backend to get a real ID
      console.log('[handleCreateTool] Sending payload:', payload);
      const data: any = await api.call({
        method: 'POST',
        path: '/user/tools',
        body: payload,
      });
      console.log('[handleCreateTool] Received response:', data);

      const savedTool = mapCustomTool(data as CustomToolApiModel);
      console.log('[handleCreateTool] Mapped tool:', savedTool);

      const extendedSavedTool: ExtendedToolListItem = {
        ...savedTool,
        createdAt: data.createdAt || new Date().toISOString(),
        isActive: false,
        isCustom: true,
        isDefault: false,
        tags: []
      };

      console.log('[handleCreateTool] Adding tool to state:', extendedSavedTool);
      setTools(prev => {
        console.log('[handleCreateTool] Previous tools:', prev.length);
        const newTools = [extendedSavedTool, ...prev];
        console.log('[handleCreateTool] New tools:', newTools.length);
        return newTools;
      });
      setSelectedToolId(savedTool.id);

      const { form: savedForm, meta } = toolToFormState(savedTool);
      setFormState(savedForm);
      setInitialFormState(savedForm);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);
    } catch (err) {
      console.error('Failed to create tool:', err);
      alert('Failed to create tool. Please try again.');
    }
  };

  const handleCloneTool = async () => {
    if (!selectedTool || !formState) return;

    // Clone the current form state with a new name
    const clonedForm = {
      ...formState,
      id: null, // Clear ID to create new tool
      name: `${formState.name} (Copy)`
    };

    // Validate and get schemas
    const { inputSchema, outputSchema, testCases, maxTimeout } = validateFormState(clonedForm);

    const payload = buildSavePayload(
      clonedForm,
      inputSchema,
      outputSchema,
      testCases,
      maxTimeout,
      null // No existing ID
    );

    try {
      const data: any = await api.call({
        method: 'POST',
        path: '/user/tools',
        body: payload,
      });

      const savedTool = mapCustomTool(data as CustomToolApiModel);
      const extendedSavedTool: ExtendedToolListItem = {
        ...savedTool,
        createdAt: data.createdAt || new Date().toISOString(),
        isActive: false,
        isCustom: true,
        isDefault: false,
        tags: []
      };

      setTools(prev => [extendedSavedTool, ...prev].sort(sortTools));
      setSelectedToolId(savedTool.id);

      const { form: savedForm, meta } = toolToFormState(savedTool);
      setFormState(savedForm);
      setInitialFormState(savedForm);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);

      toast.success('Tool cloned successfully');
    } catch (err) {
      console.error('Failed to clone tool:', err);
      toast.error('Failed to clone tool. Please try again.');
    }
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

    // All tools have real IDs now - we update existing tools
    const isNewTool = false; // No more drafts - all tools are saved immediately on creation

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
      const savedTool = mapCustomTool(data as CustomToolApiModel);
      const extendedSavedTool: ExtendedToolListItem = {
        ...savedTool,
        createdAt: data.createdAt || new Date().toISOString(),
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
      toast.success('Tool saved successfully');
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
      // Delete the tool from backend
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
    if (!formState || !selectedTool || !selectedTool.id) return;

    setIsTesting(true);
    setTestResult(null);

    try {
      const payload = extractTestPayload(formState);
      // Use root agent to execute the tool instead of separate test endpoint
      // Root Agent UUID: f2c8d9e0-716a-8fd3-e061-3c9d0e1f2a3b
      const data = await api.call({
        method: 'POST',
        path: '/agents/f2c8d9e0-716a-8fd3-e061-3c9d0e1f2a3b/tools/execute',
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

  // Details save function keeps state in sync and lets handleSave persist data
  const handleDetailsSave = async () => {
    if (!selectedTool || !formState) return;
    setDetailsSaveStatus('saving');

    try {
      const normalizedDetails = {
        name: detailsFormData.name.trim() || formState.name,
        description: detailsFormData.description.trim(),
        category: detailsFormData.category.trim() || formState.category,
        shortDescription: detailsFormData.shortDescription.trim(),
      };

      // Keep list state aligned so sidebar reflects latest values immediately
      setTools(prev =>
        prev.map(tool =>
          tool.id === selectedTool.id
            ? {
                ...tool,
                name: normalizedDetails.name,
                description: normalizedDetails.description,
                shortDescription: normalizedDetails.shortDescription,
                categories: normalizedDetails.category
                  ? [normalizedDetails.category]
                  : tool.categories,
              }
            : tool,
        ),
      );

      // Keep form state in sync so subsequent handleSave persists these edits
      setFormState(prev =>
        prev
          ? {
              ...prev,
              name: normalizedDetails.name,
              description: normalizedDetails.description,
              category: normalizedDetails.category,
            }
          : prev,
      );

      setDetailsFormData({
        name: normalizedDetails.name,
        shortDescription: normalizedDetails.shortDescription,
        description: normalizedDetails.description,
        category: normalizedDetails.category,
      });

      setDetailsSaveStatus('saved');
      setTimeout(() => setDetailsSaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save details:', e);
      setDetailsSaveStatus('idle');
      setSaveError('Failed to save tool details. Please try again.');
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
    console.log('[handleCombinedSave] Starting save...', {
      hasDetailsChanges,
      hasChanges,
      selectedTool: selectedTool?.id,
      detailsFormData,
      formState
    });

    // Save details if there are changes
    if (hasDetailsChanges) {
      console.log('[handleCombinedSave] Calling handleDetailsSave...');
      await handleDetailsSave();
    }

    // Save tools if there are changes
    if (hasChanges) {
      console.log('[handleCombinedSave] Calling handleSave...');
      await handleSave();
    }

    console.log('[handleCombinedSave] Save complete');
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

      // Root Agent UUID: f2c8d9e0-716a-8fd3-e061-3c9d0e1f2a3b
      const data = await api.call({
        method: 'POST',
        path: '/agents/f2c8d9e0-716a-8fd3-e061-3c9d0e1f2a3b/tools/execute',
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
    label: categoryId === 'all' ? 'All' : categoryId === 'custom' ? 'Custom' : categoryId,
    count: categoriesAndCounts.counts[categoryId] || 0,
  }));

  // Actions for detail panel
  const actions: ActionConfig[] = selectedTool ? [
    {
      id: 'invoke',
      label: isTesting ? 'Invoking...' : 'Invoke',
      variant: 'primary',
      icon: <Play size={16} />,
      loading: isTesting,
      onClick: () => handleTestTool(selectedTool.id)
    },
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
      icon: <Trash2 size={16} />,
      onClick: handleDelete,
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
  // Tab configuration for detail panel (like AgentsPage)
  const tabs: TabConfig[] = useMemo(() => {
    if (!selectedTool) return [];

    return [
      {
        id: 'details',
        label: 'Details',
        icon: <FileText size={16} />,
        component: DetailsTabContent,
        additionalProps: {
          detailsFormData,
          onDetailsChange: setDetailsFormData,
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'setup',
        label: 'Setup',
        icon: <Settings size={16} />,
        component: SetupTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'implementation',
        label: 'Implementation',
        icon: <Code size={16} />,
        component: ImplementationTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'input',
        label: 'Input',
        icon: <SlidersHorizontal size={16} />,
        component: InputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'output',
        label: 'Output',
        icon: <SlidersHorizontal size={16} />,
        component: OutputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'versions',
        label: 'Versions',
        icon: <History size={16} />,
        component: VersionsTabContent,
      },
    ];
  }, [selectedTool, detailsFormData, setDetailsFormData, formState, handleFieldChange]);

  // Custom list item renderer - Memoized for performance
  const renderListItem = React.useCallback((item: ExtendedToolListItem, isSelected: boolean, onClick: () => void) => {
    const displayName = isSelected && formState ? formState.name || 'Untitled Tool' : item.name;
    const displayDescription = isSelected && formState ? formState.description : item.description;

    return (
      <div
        key={item.id}
        className={`w-full px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex items-start gap-3 w-full">
          <div
            className={`p-2 rounded-lg flex-shrink-0 ${
              isSelected
                ? 'bg-white/15 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            {getToolIcon(item)}
          </div>
          <div className="flex-1 min-w-0">
            <div className={`font-medium ${isSelected ? 'text-white' : ''}`}>
              {displayName}
            </div>
            <div
              className={`text-xs line-clamp-2 text-neutral-500  wrap ${
                isSelected ? 'text-white' : ''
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
        {/* Custom Grouped Tools Sidebar */}
        <div className="flex flex-col h-full flex-shrink-0 border-r border-primary-200/30 dark:border-primary-700/20 overflow-hidden">
          {/* Header */}
          <div className="px-4 pt-6 pb-3 border-b border-primary-200/30 dark:border-primary-700/20">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
                  Tools
                </div>
                {headerActions}
              </div>
              {(filter === 'all' || filter === 'custom') && (
                <GradientButton onClick={handleCreateTool} variant="primary-light">
                  <Plus size={16} /> Create
                </GradientButton>
              )}
            </div>
            <div className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              Browse and test available tools for agents including browser automation and custom code
            </div>
          </div>

          {/* Search */}
          <div className="px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
              />
              <input
                type="text"
                placeholder="Search tools..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
              />
            </div>
          </div>

          {/* Filters */}
          {filters.length > 0 && (
            <div className="px-4 pb-4">
              <FilterPills
                filters={filters}
                activeFilter={filter}
                onFilterChange={(filterId) => setFilter(filterId as ToolFilter)}
              />
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="mx-4 my-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <p className="text-red-800 dark:text-red-200 text-xs">{error}</p>
            </div>
          )}

          {/* Grouped Tool List */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-6">
            {loading ? (
              <div className="flex items-center justify-center h-full text-sm text-neutral-500 dark:text-neutral-400">
                <div className="w-4 h-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
                Loading...
              </div>
            ) : filteredTools.length === 0 ? (
              <div className="flex items-center justify-center text-center h-full">
                <div>
                  <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                    No tools match your filters
                  </div>
                  <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                    Adjust search or filters to find tools
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedTools.sortedCategories.map(category => (
                  <div key={category}>
                    {/* Category Header */}
                    <div className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 uppercase tracking-wider mb-2 px-1">
                      {category}
                    </div>
                    {/* Tools in Category */}
                    <div className="space-y-2">
                      {groupedTools.groups[category].map(tool => (
                        <div key={tool.id}>
                          {renderListItem(tool, selectedToolId === tool.id, () => setSelectedToolId(tool.id))}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Detail panel with footer */}
        <div className="flex-1 flex flex-col min-h-0">
          <DetailPanel
            key={selectedTool?.id} // Force re-render when tool changes
            item={selectedTool}
            tabs={tabs}
            actions={actions}
            title={selectedTool?.name}
            subtitle={selectedTool?.shortDescription || selectedTool?.description || 'Tool information and testing'}
            quickActions={selectedTool?.isCustom ? [
              {
                id: 'clone',
                icon: <Copy size={14} />,
                onClick: handleCloneTool,
                title: 'Clone tool'
              }
            ] : []}
            emptyStateTitle="Select a tool to view details"
            emptyStateDescription="Choose a tool from the list to view details"
            headerPaddingClassName="px-6 sm:px-8 lg:px-12"
            tabPaddingClassName="px-6 sm:px-8 lg:px-12"
            contentPaddingClassName="px-6 sm:px-8 lg:px-12"
          />

          {/* Fixed footer - only render if there are actions */}
          {(leftFooterActions.length > 0 || rightFooterActions.length > 0) && (
            <div className="h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
              <PageFooter
                leftActions={leftFooterActions}
                rightActions={rightFooterActions}
                className="h-full"
                paddingClassName="px-6 sm:px-8 lg:px-12"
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
