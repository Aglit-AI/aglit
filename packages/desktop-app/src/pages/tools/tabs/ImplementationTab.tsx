import { useEffect, useMemo, useState } from 'react';

import { FolderOpen, Plus, RefreshCw, Trash2 } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import api from '../../../hooks/api';
import type { CustomToolType, ToolFormState, ToolListItem } from '../types';

interface BrowserToolField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'number';
  placeholder?: string;
  helper?: string;
  required?: boolean;
}

interface BrowserActionRow {
  id: string;
  tool: string;
  inputs: Record<string, string>;
  description: string;
  mode: 'structured' | 'json';
  rawJson: string;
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

const SHELL_TEMPLATE = '#!/bin/bash\n\n';
const DEFAULT_BROWSER_WORKFLOW = JSON.stringify({ version: 1, actions: [] }, null, 2);

const BROWSER_TOOL_OPTIONS = [
  { value: 'open_browser', label: 'Open Browser' },
  { value: 'navigate', label: 'Navigate URL' },
  { value: 'click', label: 'Click Element' },
  { value: 'type', label: 'Type Text' },
  { value: 'wait_for_selector', label: 'Wait For Selector' },
  { value: 'extract_text', label: 'Extract Text' },
  { value: 'screenshot', label: 'Capture Screenshot' },
];

const STRUCTURED_TOOL_FIELDS: Record<string, BrowserToolField[]> = {
  open_browser: [
    { name: 'url', label: 'Start URL', placeholder: 'https://example.com' },
    {
      name: 'browserProfileId',
      label: 'Browser Profile ID',
      placeholder: 'Optional profile identifier',
    },
  ],
  navigate: [{ name: 'url', label: 'URL', placeholder: 'https://example.com', required: true }],
  click: [{ name: 'selector', label: 'Selector', placeholder: '#submit-button', required: true }],
  type: [
    { name: 'selector', label: 'Selector', placeholder: '#search-input', required: true },
    { name: 'text', label: 'Text', type: 'textarea', placeholder: 'Value to type', required: true },
  ],
  wait_for_selector: [
    { name: 'selector', label: 'Selector', placeholder: '#results', required: true },
    { name: 'timeoutMs', label: 'Timeout (ms)', type: 'number', placeholder: '15000' },
  ],
  extract_text: [{ name: 'selector', label: 'Selector', placeholder: '.headline', required: true }],
  screenshot: [
    { name: 'selector', label: 'Selector (optional)', placeholder: '#hero' },
    { name: 'path', label: 'File Name (optional)', placeholder: 'screenshot.png' },
  ],
};

const generateActionId = () => `action-${Math.random().toString(36).slice(2, 10)}`;

function getFieldDefinitions(tool: string): BrowserToolField[] {
  return STRUCTURED_TOOL_FIELDS[tool] || [];
}

function parseBrowserWorkflow(document: string | undefined | null): BrowserActionsState {
  if (!document || !document.trim()) {
    return { base: { version: 1 }, actions: [] };
  }

  try {
    const parsed = JSON.parse(document);
    const actions = Array.isArray(parsed.actions) ? parsed.actions : [];
    const base = { ...parsed };
    delete base.actions;

    const mappedActions: BrowserActionRow[] = actions.map((action: any, index: number) => {
      const tool = typeof action?.tool === 'string' ? action.tool : '';
      const defs = getFieldDefinitions(tool);
      const rawInputs = action?.inputs && typeof action.inputs === 'object' ? action.inputs : {};
      const inputs: Record<string, string> = {};

      if (defs.length > 0) {
        defs.forEach(field => {
          const rawValue = rawInputs[field.name];
          if (rawValue === undefined || rawValue === null) {
            inputs[field.name] = '';
          } else if (typeof rawValue === 'string') {
            inputs[field.name] = rawValue;
          } else {
            inputs[field.name] = JSON.stringify(rawValue);
          }
        });
      }

      return {
        id: generateActionId() + index,
        tool,
        inputs,
        description: typeof action?.description === 'string' ? action.description : '',
        mode: defs.length > 0 ? 'structured' : 'json',
        rawJson: JSON.stringify(rawInputs, null, 2),
      };
    });

    return {
      base: Object.keys(base).length ? base : { version: 1 },
      actions: mappedActions,
    };
  } catch (error) {
    console.warn('Failed to parse browser workflow document', error);
    return { base: { version: 1 }, actions: [] };
  }
}

function serializeBrowserWorkflow(state: BrowserActionsState): string {
  if (!state.base.version) {
    state.base.version = 1;
  }

  const actions = state.actions.map((action, index) => {
    const toolId = action.tool.trim();
    if (!toolId) {
      throw new Error(`Action ${index + 1}: select a browser tool.`);
    }

    const defs = getFieldDefinitions(toolId);
    let inputs: Record<string, any> = {};

    if (action.mode === 'json' || defs.length === 0) {
      const raw = action.rawJson.trim();
      if (!raw) {
        inputs = {};
      } else {
        try {
          const parsed = JSON.parse(raw);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('JSON must describe an object.');
          }
          inputs = parsed;
        } catch (error) {
          throw new Error(
            `Action ${index + 1}: invalid JSON inputs – ${error instanceof Error ? error.message : error}`
          );
        }
      }
    } else {
      let base: Record<string, any> = {};
      try {
        const parsed = action.rawJson.trim() ? JSON.parse(action.rawJson) : {};
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          base = { ...parsed };
        }
      } catch {
        base = {};
      }

      defs.forEach(field => {
        const rawValue = action.inputs[field.name]?.trim();
        if (!rawValue) {
          delete base[field.name];
          if (field.required) {
            throw new Error(`Action ${index + 1}: ${field.label} is required.`);
          }
          return;
        }

        if (field.type === 'number') {
          const parsed = Number(rawValue);
          if (Number.isNaN(parsed)) {
            throw new Error(`Action ${index + 1}: ${field.label} must be a number.`);
          }
          base[field.name] = parsed;
        } else {
          base[field.name] = rawValue;
        }
      });

      inputs = base;
    }

    const result: Record<string, any> = {
      tool: toolId,
      inputs,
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
  loadError = null,
}: ImplementationTabProps) {
  const isCustomTool = Boolean(tool.isCustom && formState && onFormChange);

  if (!isCustomTool || !formState || !onFormChange) {
    return (
      <DetailSectionCard
        title="Implementation"
        description="Built-in tools do not expose their implementation details."
        className="mt-8"
      >
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          This is a built-in tool and its implementation is not accessible.
        </p>
      </DetailSectionCard>
    );
  }

  const currentType: CustomToolType = formState.type ?? 'code';
  const isShellTool = currentType === 'code';
  const implementationPath =
    formState.codeFilePath?.trim() || (isShellTool ? 'main.sh' : 'main.actions');

  const [browserState, setBrowserState] = useState<BrowserActionsState>(() =>
    parseBrowserWorkflow(formState.browserWorkflow)
  );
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
        onFormChange('implementationContent', SHELL_TEMPLATE);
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
      actions: prev.actions,
    }));
  };

  const handleAddBrowserAction = () => {
    const defaultTool = BROWSER_TOOL_OPTIONS[0]?.value ?? '';
    const defs = getFieldDefinitions(defaultTool);
    const inputs: Record<string, string> = {};
    defs.forEach(field => {
      inputs[field.name] = '';
    });

    updateBrowserState(prev => ({
      base: prev.base,
      actions: [
        ...prev.actions,
        {
          id: generateActionId(),
          tool: defaultTool,
          inputs,
          description: '',
          mode: defs.length > 0 ? 'structured' : 'json',
          rawJson: JSON.stringify({}, null, 2),
        },
      ],
    }));
  };

  const handleRemoveAction = (id: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.filter(action => action.id !== id),
    }));
  };

  const handleActionToolChange = (id: string, toolId: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action => {
        if (action.id !== id) return action;
        const defs = getFieldDefinitions(toolId);
        const inputs: Record<string, string> = {};
        defs.forEach(field => {
          inputs[field.name] = '';
        });
        return {
          ...action,
          tool: toolId,
          inputs,
          mode: defs.length > 0 ? 'structured' : 'json',
          rawJson: JSON.stringify({}, null, 2),
        };
      }),
    }));
  };

  const handleActionDescriptionChange = (id: string, value: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action =>
        action.id === id ? { ...action, description: value } : action
      ),
    }));
  };

  const handleStructuredInputChange = (id: string, fieldName: string, value: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action =>
        action.id === id
          ? {
              ...action,
              inputs: {
                ...action.inputs,
                [fieldName]: value,
              },
            }
          : action
      ),
    }));
  };

  const handleActionJsonChange = (id: string, value: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action =>
        action.id === id ? { ...action, rawJson: value } : action
      ),
    }));
  };

  const handleToggleActionMode = (id: string) => {
    updateBrowserState(prev => ({
      base: prev.base,
      actions: prev.actions.map(action => {
        if (action.id !== id) return action;
        const defs = getFieldDefinitions(action.tool);
        if (defs.length === 0) {
          return action; // No structured mode available
        }

        if (action.mode === 'structured') {
          const currentObject: Record<string, any> = {};
          defs.forEach(field => {
            const rawValue = action.inputs[field.name];
            if (rawValue) {
              if (field.type === 'number') {
                const parsed = Number(rawValue);
                currentObject[field.name] = Number.isNaN(parsed) ? rawValue : parsed;
              } else {
                currentObject[field.name] = rawValue;
              }
            }
          });
          return {
            ...action,
            mode: 'json',
            rawJson: JSON.stringify(currentObject, null, 2),
          };
        }

        // Switch from JSON to structured
        try {
          const parsed = action.rawJson.trim() ? JSON.parse(action.rawJson) : {};
          const inputs: Record<string, string> = {};
          defs.forEach(field => {
            const rawValue = parsed[field.name];
            if (rawValue === undefined || rawValue === null) {
              inputs[field.name] = '';
            } else if (typeof rawValue === 'string') {
              inputs[field.name] = rawValue;
            } else {
              inputs[field.name] = JSON.stringify(rawValue);
            }
          });
          return {
            ...action,
            mode: 'structured',
            inputs,
          };
        } catch (error) {
          setBrowserError(error instanceof Error ? error.message : String(error));
          return action;
        }
      }),
    }));
  };

  const handleOpenDirectory = async () => {
    try {
      await api.call({
        method: 'POST',
        path: '/system/open-tool-directory',
        body: { toolId: tool.id },
      });
    } catch (error) {
      console.error('Failed to open tool directory:', error);
      alert('Failed to open tool directory. The tool may not have filesystem code.');
    }
  };

  const renderBrowserActions = () => (
    <div className="space-y-6">
      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        All inputs support referencing previous outputs via expressions like{' '}
        <code>history[0].output.value</code>.
      </p>

      <div className="grid gap-3">
        <label
          className="text-sm font-semibold text-neutral-900 dark:text-neutral-100"
          htmlFor="browser-description"
        >
          Workflow Description
        </label>
        <input
          id="browser-description"
          type="text"
          className="px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
          value={browserState.base.description ?? ''}
          onChange={e => handleBrowserBaseChange('description', e.target.value)}
          placeholder="Explain what this browser flow accomplishes"
        />
      </div>

      {browserError && (
        <div className="p-3 text-sm text-red-600 dark:text-red-400 border border-red-200 dark:border-red-700 bg-red-50 dark:bg-red-900/20 rounded">
          {browserError}
        </div>
      )}

      <div className="space-y-4">
        {(browserState.actions ?? []).map((action, index) => {
          const defs = getFieldDefinitions(action.tool);
          const showStructured = action.mode === 'structured' && defs.length > 0;

          return (
            <div
              key={action.id}
              className="rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 p-4 space-y-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                    Action {index + 1}
                  </span>
                  <select
                    className="px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                    value={action.tool}
                    onChange={e => handleActionToolChange(action.id, e.target.value)}
                  >
                    <option value="">Select a browser tool…</option>
                    {BROWSER_TOOL_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  {defs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => handleToggleActionMode(action.id)}
                      className="px-3 py-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 rounded transition-colors"
                    >
                      {showStructured ? 'Use JSON' : 'Use Form'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveAction(action.id)}
                    className="inline-flex items-center gap-1 text-xs text-red-500 hover:text-red-600"
                  >
                    <Trash2 size={14} />
                    Remove
                  </button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label
                    className="text-xs font-semibold text-neutral-700 dark:text-neutral-300"
                    htmlFor={`action-description-${action.id}`}
                  >
                    Description (optional)
                  </label>
                  <input
                    id={`action-description-${action.id}`}
                    type="text"
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                    value={action.description}
                    onChange={e => handleActionDescriptionChange(action.id, e.target.value)}
                    placeholder="Explain what this action does"
                  />
                </div>
              </div>

              {showStructured ? (
                <div className="grid gap-3">
                  {defs.map(field => (
                    <div key={`${action.id}-${field.name}`} className="space-y-1">
                      <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                        {field.label}
                        {field.required ? ' *' : ''}
                      </label>
                      {field.type === 'textarea' ? (
                        <textarea
                          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 font-mono"
                          rows={4}
                          value={action.inputs[field.name] ?? ''}
                          onChange={e =>
                            handleStructuredInputChange(action.id, field.name, e.target.value)
                          }
                          placeholder={field.placeholder}
                          spellCheck={false}
                        />
                      ) : (
                        <input
                          type={field.type === 'number' ? 'number' : 'text'}
                          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                          value={action.inputs[field.name] ?? ''}
                          onChange={e =>
                            handleStructuredInputChange(action.id, field.name, e.target.value)
                          }
                          placeholder={field.placeholder}
                        />
                      )}
                      {field.helper && (
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          {field.helper}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                    Inputs (JSON)
                  </label>
                  <textarea
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 font-mono"
                    rows={6}
                    value={action.rawJson}
                    onChange={e => handleActionJsonChange(action.id, e.target.value)}
                    placeholder={`{
  "selector": "#email",
  "value": history[0].output.url
}`}
                    spellCheck={false}
                  />
                </div>
              )}
            </div>
          );
        })}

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
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Implementation Details"
        description={
          isShellTool
            ? 'Provide a shell script that implements this tool. Scripts run inside the agent workspace sandbox.'
            : 'Define a browser automation workflow using structured actions.'
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg overflow-hidden border border-neutral-300 dark:border-neutral-700">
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

            {isLoading && (
              <span className="inline-flex items-center gap-2 px-2 py-1 text-xs text-neutral-600 dark:text-neutral-400 bg-neutral-200 dark:bg-neutral-700 rounded-full">
                <RefreshCw size={12} className="animate-spin" /> Loading…
              </span>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wide text-neutral-600 dark:text-neutral-400">
              Implementation File Path <span className="text-red-500">*</span>
            </label>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Files are stored inside{' '}
              <code className="px-1 py-0.5 bg-neutral-200/60 dark:bg-neutral-700 rounded">
                {toolDirectoryDisplay}
              </code>
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={implementationPath}
                onChange={e => onFormChange('codeFilePath', e.target.value)}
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
              <p className="text-sm text-red-600 dark:text-red-400">{loadError}</p>
            )}
          </div>
        </div>
      </DetailSectionCard>

      {isShellTool ? (
        <DetailSectionCard
          title="Shell Implementation"
          description="Author the shell script that powers this tool."
        >
          <textarea
            className="w-full min-h-[420px] px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono"
            value={formState.implementationContent ?? ''}
            onChange={e => handleImplementationChange(e.target.value)}
            placeholder={`${SHELL_TEMPLATE}# Add your implementation inside ${implementationPath || 'main.sh'}`}
            spellCheck={false}
          />
        </DetailSectionCard>
      ) : (
        <DetailSectionCard
          title="Browser Workflow"
          description="Configure the step-by-step automation for this tool."
        >
          {renderBrowserActions()}
        </DetailSectionCard>
      )}
    </div>
  );
}
