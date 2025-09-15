import React, { useEffect, useState } from 'react';

import { Flag, Settings as SettingsIcon, Shield, User, X } from 'lucide-react';

import { MCPTool } from '../../hooks/useTools';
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

type TabType = 'context' | 'flags' | 'setup';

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
      setLocalFlags(toolFlags || {});
    }
  }, [tool, context, toolFlags]);

  const handleSave = () => {
    onContextChange(localContext);
    onToolFlagsChange(localFlags);
    onSave();
  };

  const handleReset = () => {
    setLocalContext(context || '');
    setLocalFlags(toolFlags || {});
  };

  const tabs = [
    { id: 'context' as TabType, name: 'Context', icon: <User size={14} /> },
    { id: 'flags' as TabType, name: 'Flags', icon: <Flag size={14} /> },
    { id: 'setup' as TabType, name: 'Setup', icon: <Shield size={14} /> },
  ];

  const renderFlagsForm = () => {
    if (!tool?.flagsSchema?.properties) {
      return (
        <div className="text-center py-8">
          <Flag className="mx-auto h-12 w-12 text-neutral-400 mb-4" />
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            This tool doesn't have configurable flags.
          </p>
        </div>
      );
    }

    const properties = tool.flagsSchema.properties;

    return (
      <div className="space-y-4">
        {Object.entries(properties).map(([key, schema]: [string, any]) => (
          <div key={key}>
            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
              {schema.title || key.charAt(0).toUpperCase() + key.slice(1)}
            </label>
            {schema.description && (
              <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                {schema.description}
              </p>
            )}

            {schema.type === 'string' ? (
              <input
                type="text"
                value={localFlags[key] || ''}
                onChange={e => setLocalFlags(prev => ({ ...prev, [key]: e.target.value }))}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder={schema.default || ''}
              />
            ) : schema.type === 'number' ? (
              <input
                type="number"
                value={localFlags[key] || ''}
                onChange={e =>
                  setLocalFlags(prev => ({
                    ...prev,
                    [key]: e.target.value ? Number(e.target.value) : undefined,
                  }))
                }
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder={schema.default?.toString() || ''}
              />
            ) : schema.type === 'boolean' ? (
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={localFlags[key] || false}
                  onChange={e => setLocalFlags(prev => ({ ...prev, [key]: e.target.checked }))}
                  className="rounded border-neutral-300 dark:border-neutral-600 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="ml-2 text-sm text-neutral-900 dark:text-neutral-100">
                  {schema.title || key}
                </span>
              </label>
            ) : schema.type === 'array' ? (
              <textarea
                value={Array.isArray(localFlags[key]) ? localFlags[key].join('\n') : ''}
                onChange={e =>
                  setLocalFlags(prev => ({
                    ...prev,
                    [key]: e.target.value.split('\n').filter(Boolean),
                  }))
                }
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                rows={3}
                placeholder="Enter one item per line"
              />
            ) : (
              <input
                type="text"
                value={JSON.stringify(localFlags[key] || '')}
                onChange={e => {
                  try {
                    setLocalFlags(prev => ({ ...prev, [key]: JSON.parse(e.target.value) }));
                  } catch {
                    setLocalFlags(prev => ({ ...prev, [key]: e.target.value }));
                  }
                }}
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                placeholder="JSON value"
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

  if (!isOpen || !tool) return null;

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[600px] max-w-[95vw] max-h-[90vh] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            Configure {tool.name || tool.id}
          </h2>
          {tool.description && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
              {tool.description}
            </p>
          )}
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div className="border-b border-neutral-200 dark:border-neutral-700">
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
        <div className="flex-1 overflow-auto">
          <div className="p-6">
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

            {activeTab === 'flags' && renderFlagsForm()}
            {activeTab === 'setup' && renderSetupTab()}
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-neutral-200 dark:border-neutral-700 px-6 py-4">
          <div className="flex justify-between">
            <button
              onClick={handleReset}
              className="px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
            >
              Reset
            </button>
            <GradientButton onClick={handleSave} variant="light">
              Save Changes
            </GradientButton>
          </div>
        </div>
      </div>
    </div>
  );
}
