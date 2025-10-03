import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Plus, Trash2, RefreshCw } from 'lucide-react';

import api from '../../../hooks/api';
import type { CustomToolType, ToolFormState, ToolListItem } from '../types';

interface BrowserActionRow {
  id: string;
  tool: string;
  inputs: string;
  description: string;
}

interface BrowserActionsState {
  base: Record<string, any>;
  actions: BrowserActionRow[];
}

interface ImplementationTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
  onReload?: () => void;
  isLoading?: boolean;
  loadError?: string | null;
}

const BROWSER_TOOL_OPTIONS = [
  { value: 'open_browser', label: 'Open Browser' },
  { value: 'navigate', label: 'Navigate URL' },
  { value: 'click', label: 'Click Element' },
  { value: 'type', label: 'Type Text' },
  { value: 'wait_for_selector', label: 'Wait For Selector' },
  { value: 'extract_text', label: 'Extract Text' },
  { value: 'screenshot', label: 'Capture Screenshot' }
];

const generateActionId = () => `action-${Math.random().toString(36).slice(2, 10)}`;

const DEFAULT_BROWSER_WORKFLOW = JSON.stringify({ version: 1, actions: [] }, null, 2);

function parseBrowserWorkflow(document: string | undefined | null): BrowserActionsState {
  if (!document || !document.trim()) {
    return { base: { version: 1 }, actions: [] };
  }

  try {
    const parsed = JSON.parse(document);
    const { actions, ...base } = parsed;
    const normalizedActions = Array.isArray(actions) ? actions : [];
    return {
      base: Object.keys(base).length ? base : { version: 1 },
      actions: normalizedActions.map((action: any, index: number) => ({
        id: generateActionId() + index,
        tool: typeof action?.tool === 'string' ? action.tool : '',
        inputs: JSON.stringify(action?.inputs ?? action?.arguments ?? {}, null, 2),
        description: typeof action?.description === 'string' ? action.description : ''
      }))
    };
  } catch (error) {
    console.warn('Failed to parse browser workflow document', error);
    return { base: { version: 1 }, actions: [] };
  }
}

function serializeBrowserWorkflow(state: BrowserActionsState): string {
  const actions = state.actions.map(action => {
    let parsedInputs: any = {};
    if (action.inputs.trim()) {
      try {
        parsedInputs = JSON.parse(action.inputs);
      } catch (error) {
        throw new Error(`Action "${action.tool || 'unknown'}" has invalid JSON inputs: ${error instanceof Error ? error.message : error}`);
      }
    }

    const result: Record<string, any> = {
      tool: action.tool,
      inputs: parsedInputs
    };

    if (action.description.trim()) {
      result.description = action.description.trim();
    }

    return result;
  });

  return JSON.stringify({ ...state.base, actions }, null, 2);
}

export function ImplementationTab({
  tool,
  formState,
  onFormChange,
  onReload,
  isLoading = false,
  loadError = null
}: ImplementationTabProps) {
  const isCustomTool = Boolean(tool.isCustom && formState && onFormChange);

  if (!isCustomTool || !formState || !onFormChange) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-8 px-8">
          <div className="text-center py-12">
            <div className="text-neutral-500 dark:text-neutral-400 mb-2">
              Implementation not available
            </div>
            <div className="text-sm text-neutral-400 dark:text-neutral-500">
              This is a built-in tool and its implementation is not accessible.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentType: CustomToolType = formState.type ?? 'code';
  const isShellTool = currentType === 'code';
  const implementationPath = formState.codeFilePath?.trim() || (isShellTool ? 'main.sh' : 'main.actions');

  const [browserState, setBrowserState] = useState<BrowserActionsState>(() => parseBrowserWorkflow(formState.browserWorkflow));
  const [browserError, setBrowserError] = useState<string | null>(null);

  useEffect(() => {
    setBrowserState(parseBrowserWorkflow(formState.browserWorkflow));
  }, [formState.browserWorkflow]);

  const toolDirectoryDisplay = useMemo(() => `~/.aglit-ai/tools/${tool.id}`, [tool.id]);

  const handleTypeToggle = (nextType: CustomToolType) => {
    if (nextType === currentType) return;
    onFormChange('type', nextType);

    if (nextType === 'code') {
      onFormChange('codeFilePath', 'main.sh');
      if (!formState.implementationContent || !formState.implementationContent.trim()) {
        onFormChange('implementationContent', '#!/bin/bash\n\n');
      }
      setBrowserError(null);
    } else {
      onFormChange('codeFilePath', 'main.actions');
      const existing = formState.browserWorkflow?.trim();
      const nextWorkflow = existing && existing !== '{}' ? existing : DEFAULT_BROWSER_WORKFLOW;
      onFormChange('browserWorkflow', nextWorkflow);
      setBrowserState(parseBrowserWorkflow(nextWorkflow));
      setBrowserError(null);
    }
  };

  const handleImplementationChange = (value: string) => {
    onFormChange('implementationContent', value);
  };

  const updateBrowserState = (updater: (prev: BrowserActionsState) => BrowserActionsState) => {
    setBrowserState(prev => {
      const next = updater(prev);
      try {
        const serialized = serializeBrowserWorkflow(next);
        onFormChange('browserWorkflow', serialized);
        setBrowserError(null);
      } catch (error) {
        setBrowserError(error instanceof Error ? error.message : String(error));
      }
      return next;
    });
  };

  const handleBrowserBaseChange = (field: string, value: string) => {
    updateBrowserState(prev => ({
      base: { ...prev.base, [field]: value },
      actions: prev.actions
    }));
  };

  const handleAddBrowserAction = () => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: [
        ...prev.actions,
        {
          id: generateActionId(),
          tool: BROWSER_TOOL_OPTIONS[0]?.value || '',
          inputs: '{\n  \n}',
          description: ''
        }
      ]
    }));
  };

  const handleUpdateAction = (id: string, field: keyof BrowserActionRow, value: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action => action.id === id ? { ...action, [field]: value } : action)
    }));
  };

  const handleRemoveAction = (id: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.filter(action => action.id !== id)
    }));
  };

  const handleOpenDirectory = async () => {
    try {
      await api.call({
        method: 'POST',
        path: '/system/open-tool-directory',
        body: { toolId: tool.id }
      });
    } catch (error) {
      console.error('Failed to open tool directory:', error);
      alert('Failed to open tool directory. The tool may not have filesystem code.');
    }
  };

  const renderBrowserActions = () => (
    <div className="space-y-6">
      <div className="grid gap-3">
        <label className="text-sm font-semibold text-neutral-900 dark:text-neutral-100" htmlFor="browser-description">
          Workflow Description
        </label>
        <input
          id="browser-description"
          type="text"
          className="px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
          value={browserState.base.description ?? ''}
          onChange={(e) => handleBrowserBaseChange('description', e.target.value)}
          placeholder="Explain what this browser flow accomplishes"
        />
      </div>

      {browserError && (
        <div className="p-3 text-sm text-red-600 dark:text-red-400 border border-red-200 dark:border-red-700 bg-red-50 dark:bg-red-900/20 rounded">
          {browserError}
        </div>
      )}

      <div className="space-y-4">
        {(browserState.actions ?? []).map((action, index) => (
          <div key={action.id} className="rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h5 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Action {index + 1}
              </h5>
              <button
                type="button"
                onClick={() => handleRemoveAction(action.id)}
                className="inline-flex items-center gap-1 text-xs text-red-500 hover:text-red-600"
              >
                <Trash2 size={14} />
                Remove
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300" htmlFor={`action-tool-${action.id}`}>
                  Browser Tool
                </label>
                <select
                  id={`action-tool-${action.id}`}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                  value={action.tool}
                  onChange={(e) => handleUpdateAction(action.id, 'tool', e.target.value)}
                >
                  <option value="">Select a browser tool…</option>
                  {BROWSER_TOOL_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300" htmlFor={`action-description-${action.id}`}>
                  Description (optional)
                </label>
                <input
                  id={`action-description-${action.id}`}
                  type="text"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                  value={action.description}
                  onChange={(e) => handleUpdateAction(action.id, 'description', e.target.value)}
                  placeholder="Explain what this action does"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300" htmlFor={`action-inputs-${action.id}`}>
                Inputs (JSON)
              </label>
              <textarea
                id={`action-inputs-${action.id}`}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 font-mono"
                rows={5}
                value={action.inputs}
                onChange={(e) => handleUpdateAction(action.id, 'inputs', e.target.value)}
                placeholder={`{
  "selector": "#email",
  "value": history[0].output.url
}`}
                spellCheck={false}
              />
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={handleAddBrowserAction}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-neutral-900 dark:text-neutral-100 bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 rounded-lg transition-colors"
        >
          <Plus size={16} />
          Add Action
        </button>
      </div>
    </div>
  );

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-3xl mx-auto py-8 px-8 space-y-8">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-4">
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">Implementation Type</h3>
              <div className="inline-flex rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 overflow-hidden">
                <button
                  type="button"
                  onClick={() => handleTypeToggle('code')}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    currentType === 'code'
                      ? 'bg-sky-500 text-white'
                      : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                  }`}
                >
                  Shell Script
                </button>
                <button
                  type="button"
                  onClick={() => handleTypeToggle('browser')}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    currentType === 'browser'
                      ? 'bg-sky-500 text-white'
                      : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                  }`}
                >
                  Browser Actions
                </button>
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Implementation File Path <span className="text-red-500">*</span>
              </h4>
              <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                Files are stored inside <code className="px-1 py-0.5 bg-neutral-200/60 dark:bg-neutral-700 rounded">{toolDirectoryDisplay}</code>
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={implementationPath}
                  onChange={(e) => onFormChange('codeFilePath', e.target.value)}
                  className="flex-1 px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                  placeholder={isShellTool ? 'main.sh' : 'main.actions'}
                  required
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onReload}
                    disabled={isLoading}
                    className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-900 dark:text-neutral-100 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <RefreshCw size={16} className={isLoading ? 'animate-spin' : ''} />
                    Reload
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenDirectory}
                    className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm bg-sky-500 hover:bg-sky-600 text-white rounded-lg transition-colors"
                  >
                    <FolderOpen size={16} />
                    Open Folder
                  </button>
                </div>
              </div>
              {loadError && (
                <p className="text-sm text-red-600 dark:text-red-400 mt-2">{loadError}</p>
              )}
            </div>
          </div>

          {isShellTool ? (
            <textarea
              className="w-full min-h-[420px] px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono"
              value={formState.implementationContent ?? ''}
              onChange={(e) => handleImplementationChange(e.target.value)}
              placeholder={`#!/bin/bash\n\n# Add your implementation inside ${implementationPath || 'main.sh'}`}
              spellCheck={false}
            />
          ) : (
            renderBrowserActions()
          )}
        </div>
      </div>
    </div>
  );
}
