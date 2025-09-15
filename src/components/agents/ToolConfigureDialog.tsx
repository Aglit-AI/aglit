import React, { useEffect, useState } from 'react';

import { Flag, Settings as SettingsIcon, Shield, User } from 'lucide-react';

import { MCPTool } from '../../types/toolTypes';
import { Dialog } from '../universal/Dialog';
import { GradientButton } from '../universal/GradientButton';

interface ToolConfigureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  tool: MCPTool | null;
  context: string;
  toolFlags: Record<string, any>;
  onContextChange: (context: string) => void;
  onToolFlagsChange: (flags: Record<string, any>) => void;
  onSave: () => void;
}

type TabType = 'context' | 'security' | 'setup';

export function ToolConfigureDialog({
  isOpen,
  onClose,
  tool,
  context,
  toolFlags,
  onContextChange,
  onToolFlagsChange,
  onSave,
}: ToolConfigureDialogProps) {
  const [activeTab, setActiveTab] = useState<TabType>('context');
  const [localContext, setLocalContext] = useState('');
  const [localFlags, setLocalFlags] = useState<Record<string, any>>({});

  // Initialize local state when tool changes
  useEffect(() => {
    if (tool) {
      setLocalContext(context || '');

      // Initialize flags with defaults from schema if available
      const defaultFlags: Record<string, any> = {};
      if (tool.security?.properties) {
        Object.entries(tool.security.properties).forEach(([key, schema]: [string, any]) => {
          if (schema.default !== undefined) {
            defaultFlags[key] = schema.default;
          }
        });
      }

      // Merge defaults with existing tool flags (existing flags override defaults)
      setLocalFlags({ ...defaultFlags, ...(toolFlags || {}) });
    }
  }, [tool, context, toolFlags]);

  const handleSave = () => {
    onContextChange(localContext);
    onToolFlagsChange(localFlags);
    onSave();
  };

  const handleReset = () => {
    setLocalContext(context || '');

    // Reset to defaults from schema if available
    const defaultFlags: Record<string, any> = {};
    if (tool?.security?.properties) {
      Object.entries(tool.security.properties).forEach(([key, schema]: [string, any]) => {
        if (schema.default !== undefined) {
          defaultFlags[key] = schema.default;
        }
      });
    }

    // Merge defaults with existing tool flags (existing flags override defaults)
    setLocalFlags({ ...defaultFlags, ...(toolFlags || {}) });
  };

  const tabs = [
    { id: 'context' as TabType, name: 'Context', icon: <User size={14} /> },
    { id: 'security' as TabType, name: 'Security', icon: <Shield size={14} /> },
    { id: 'setup' as TabType, name: 'Setup', icon: <SettingsIcon size={14} /> },
  ];

  const renderSecurityForm = () => {
    if (!tool?.security?.properties) {
      return (
        <div className="text-center py-8">
          <Shield className="mx-auto h-12 w-12 text-neutral-400 mb-4" />
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            This tool doesn't have configurable security settings.
          </p>
        </div>
      );
    }

    const properties = tool.security.properties;

    return (
      <div className="space-y-4">
        {Object.entries(properties).map(([key, schema]: [string, any]) => (
          <div key={key} className="space-y-2">
            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100">
              {schema.title || key.charAt(0).toUpperCase() + key.slice(1)}
            </label>
            {schema.description && (
              <p className="text-xs text-neutral-600 dark:text-neutral-400">{schema.description}</p>
            )}

            {schema.type === 'string' ? (
              <input
                type="text"
                value={localFlags[key] != null ? String(localFlags[key]) : ''}
                onChange={e => setLocalFlags(prev => ({ ...prev, [key]: e.target.value }))}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder={schema.default ? `Default: ${schema.default}` : 'Enter value...'}
              />
            ) : schema.type === 'number' ? (
              <input
                type="number"
                value={localFlags[key] != null ? String(localFlags[key]) : ''}
                onChange={e =>
                  setLocalFlags(prev => ({
                    ...prev,
                    [key]: e.target.value ? Number(e.target.value) : undefined,
                  }))
                }
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder={
                  schema.default !== undefined ? `Default: ${schema.default}` : 'Enter number...'
                }
              />
            ) : schema.type === 'boolean' ? (
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={
                    localFlags[key] !== undefined ? localFlags[key] : schema.default || false
                  }
                  onChange={e => setLocalFlags(prev => ({ ...prev, [key]: e.target.checked }))}
                  className="rounded border-neutral-300 dark:border-neutral-600 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="ml-2 text-sm text-neutral-900 dark:text-neutral-100">
                  {schema.title || key}
                  {schema.default !== undefined && (
                    <span className="text-xs text-neutral-500 ml-1">
                      (default: {schema.default.toString()})
                    </span>
                  )}
                </span>
              </label>
            ) : schema.type === 'array' ? (
              <textarea
                value={
                  Array.isArray(localFlags[key])
                    ? localFlags[key].join('\n')
                    : localFlags[key] != null
                      ? String(localFlags[key])
                      : ''
                }
                onChange={e =>
                  setLocalFlags(prev => ({
                    ...prev,
                    [key]: e.target.value.split('\n').filter(Boolean),
                  }))
                }
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                rows={3}
                placeholder={
                  schema.default && Array.isArray(schema.default) && schema.default.length > 0
                    ? `Default: ${schema.default.join(', ')}\n\nEnter one item per line`
                    : 'Enter one item per line'
                }
              />
            ) : (
              <input
                type="text"
                value={
                  typeof localFlags[key] === 'object'
                    ? JSON.stringify(localFlags[key] || '')
                    : localFlags[key] != null
                      ? String(localFlags[key])
                      : ''
                }
                onChange={e => {
                  try {
                    setLocalFlags(prev => ({ ...prev, [key]: JSON.parse(e.target.value) }));
                  } catch {
                    setLocalFlags(prev => ({ ...prev, [key]: e.target.value }));
                  }
                }}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder={
                  schema.default !== undefined ? `Default: ${schema.default}` : 'Enter value...'
                }
              />
            )}
          </div>
        ))}
      </div>
    );
  };

  const renderSetupTab = () => {
    const requiresAuth = tool?.requiresAuth;

    return (
      <div className="space-y-6">
        <div className="text-center py-6">
          <Shield className="mx-auto h-12 w-12 text-neutral-400 mb-4" />

          {requiresAuth ? (
            <>
              <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                Authentication Required
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
                This tool requires OAuth authentication to access external services.
              </p>

              {/* TODO: Add actual OAuth status checking */}
              <div className="bg-neutral-50 dark:bg-neutral-800 rounded-lg p-4 mb-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      Google Account
                    </p>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">Not connected</p>
                  </div>
                  <GradientButton variant="light" size="sm">
                    Connect
                  </GradientButton>
                </div>
              </div>
            </>
          ) : (
            <>
              <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                No Authentication Required
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                This tool doesn't require external authentication.
              </p>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Configure ${tool?.name || tool?.id || 'Tool'}`}
      maxWidth="xl"
      showCloseButton={true}
    >
      {tool && (
        <>
          {/* Tool description */}
          {tool.description && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
              {tool.description}
            </p>
          )}

          {/* Tabs */}
          <div className="border-b border-neutral-200 dark:border-neutral-700 -mx-6 mb-6">
            <nav className="flex space-x-8 px-6">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-4 px-1 border-b-2 font-medium text-sm flex items-center gap-2 transition-colors ${
                    activeTab === tab.id
                      ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                      : 'border-transparent text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-300 hover:border-neutral-300'
                  }`}
                >
                  {tab.icon}
                  {tab.name}
                </button>
              ))}
            </nav>
          </div>

          {/* Tab Content */}
          <div className="max-h-[400px] overflow-y-auto mb-6">
            {activeTab === 'context' && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                    Tool Context
                  </label>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Provide additional context or instructions for this tool. This helps the AI
                    understand how to use the tool more effectively.
                  </p>
                  <textarea
                    value={localContext}
                    onChange={e => setLocalContext(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg min-h-[200px] resize-y focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                    placeholder="Enter context or instructions for this tool..."
                  />
                </div>
              </div>
            )}

            {activeTab === 'security' && renderSecurityForm()}
            {activeTab === 'setup' && renderSetupTab()}
          </div>

          {/* Footer */}
          <div className="border-t border-neutral-200 dark:border-neutral-700 -mx-6 px-6 pt-4">
            <div className="flex justify-between">
              <button
                onClick={handleReset}
                className="px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
              >
                Reset
              </button>
              <GradientButton onClick={handleSave} variant="light">
                Save
              </GradientButton>
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}
