import React, { useState } from 'react';

import { ChevronDown, HelpCircle, Play } from 'lucide-react';

import { AgentToolContext } from '../../../shared/types/agent-types';
import { MCPTool } from '../../types/toolTypes';
import { getCompanyIcon, getCompanyName } from '../../utils/toolsDisplay';
import { ToolTestModal } from '../tools/ToolTestModal';

interface ToolsListProps {
  tools: MCPTool[];
  selectedTools?: Record<string, boolean>;
  toolContext?: Partial<Record<string, AgentToolContext>>;
  onToggleTool?: (toolName: string) => void;
  onContextChange?: (toolName: string, context: string) => void;
  onToggleAutoExecute?: (toolName: string) => void;
  onClearProvider?: (tools: MCPTool[]) => void;
  onTestTool?: (tool: MCPTool) => void;
  showContextInputs?: boolean;
  showAutoExecuteToggles?: boolean;
  showTestButtons?: boolean;
  className?: string;
}

const providerGroupMap: Record<string, string> = {
  system: 'system',
  agentbuilder: 'system',
  'user-tools': 'system',
  'user_tools': 'system',
  'tool-builder': 'system',
  toolbuilder: 'system',
  apple: 'apple',
  'apple-provider': 'apple',
  'browser-provider': 'macos',
  'terminal-provider': 'macos',
};

const normalizeProviderId = (providerId?: string): string => {
  const raw = providerId || 'other';
  const normalized = raw.toLowerCase();
  return providerGroupMap[normalized] || raw;
};

export function ToolsList({
  tools,
  selectedTools = {},
  toolContext = {},
  onToggleTool,
  onContextChange,
  onToggleAutoExecute,
  onClearProvider,
  onTestTool,
  showContextInputs = false,
  showAutoExecuteToggles = false,
  showTestButtons = false,
  className = '',
}: ToolsListProps) {
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>({});
  const [testModalTool, setTestModalTool] = useState<MCPTool | null>(null);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);

  // Group tools by provider
  const grouped = tools.reduce((acc, tool) => {
    const providerId = normalizeProviderId(tool.providerId);
    if (!acc[providerId]) {
      acc[providerId] = [];
    }
    acc[providerId].push(tool);
    return acc;
  }, {} as Record<string, MCPTool[]>);

  const toggleProvider = (providerId: string) => {
    setCollapsedProviders(prev => ({
      ...prev,
      [providerId]: !prev[providerId],
    }));
  };

  const handleTestTool = (tool: MCPTool) => {
    setTestModalTool(tool);
    setIsTestModalOpen(true);
  };

  const handleExecuteTool = async (
    tool: MCPTool,
    _parameters: Record<string, any>,
    _browserProfileId?: string,
    _terminalProfileId?: string,
    _sessionId?: string
  ) => {
    if (onTestTool) {
      return await onTestTool(tool);
    }
    throw new Error('Tool execution not available');
  };

  if (tools.length === 0) {
    return (
      <div className={`text-center py-8 text-warm-600 ${className}`}>
        <div>No tools available</div>
        <div className="text-sm mt-1">Tools will appear here once the MCP server is connected</div>
      </div>
    );
  }

  return (
    <div className={`space-y-3 ${className}`}>
      {Object.entries(grouped).map(([providerId, providerTools]) => (
        <div key={providerId} className="rounded border border-warm-300">
          <div className="flex items-center justify-between px-3 py-2 bg-white/70">
            <div className="flex items-center gap-2">
              {(() => {
                const Icon = getCompanyIcon(providerId);
                return <Icon size={16} />;
              })()}
              <div className="text-sm font-medium">{getCompanyName(providerId)}</div>
            </div>
            <div className="flex items-center gap-2">
              {onClearProvider && (
                <button
                  onClick={() => onClearProvider(providerTools)}
                  className="px-2 py-1 text-xs rounded bg-white border border-warm-300 hover:bg-warm-100"
                >
                  Clear
                </button>
              )}
              <button
                onClick={() => toggleProvider(providerId)}
                className="p-1 rounded border border-warm-300 hover:bg-warm-100"
                title={collapsedProviders[providerId] ? 'Expand' : 'Collapse'}
                aria-label={collapsedProviders[providerId] ? 'Expand group' : 'Collapse group'}
              >
                <ChevronDown
                  size={14}
                  className={`transition-transform ${collapsedProviders[providerId] ? '-rotate-90' : 'rotate-0'}`}
                />
              </button>
            </div>
          </div>
          {!collapsedProviders[providerId] && (
            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {providerTools.map(tool => (
                <div
                  key={tool.id}
                  className={`
                    relative rounded-lg border-2 transition-all duration-200 overflow-hidden
                    ${
                      selectedTools[tool.id]
                        ? 'border-green-400 bg-green-50/30 shadow-md ring-1 ring-green-400/20'
                        : 'border-warm-200 bg-white hover:border-warm-300 hover:shadow-sm'
                    }
                  `}
                >
                  {/* Main tool selection */}
                  <div className="p-4">
                    <label className="flex items-start gap-3 cursor-pointer">
                      <div className="flex items-center pt-0.5">
                        <input
                          type="checkbox"
                          className="w-4 h-4 text-green-600 border-warm-300 rounded focus:ring-green-500 focus:ring-2"
                          checked={!!selectedTools[tool.id]}
                          onChange={() => onToggleTool?.(tool.id)}
                          disabled={!onToggleTool}
                        />
                      </div>
                      <div className="flex-1 min-w-0 pr-2">
                        <div className="flex items-center justify-between mb-1">
                          <h3 className="text-sm font-semibold text-warm-900 truncate">
                            {tool.name}
                          </h3>
                          <div className="flex items-center gap-2 shrink-0">
                            {tool.categories?.[0] && (
                              <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-warm-100 text-warm-700 capitalize">
                                {tool.categories[0]}
                              </span>
                            )}
                            {showTestButtons && (
                              <button
                                onClick={e => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleTestTool(tool);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-blue-100 text-blue-700 hover:bg-blue-200 transition-colors"
                                title="Test this tool"
                              >
                                <Play className="h-3 w-3" />
                                Test
                              </button>
                            )}
                          </div>
                        </div>
                        {tool.description && (
                          <p className="text-xs text-warm-600 leading-relaxed">
                            {tool.description}
                          </p>
                        )}
                      </div>
                    </label>
                  </div>

                  {/* Context input when selected */}
                  {selectedTools[tool.id] && showContextInputs && onContextChange && (
                    <div className="border-t border-warm-200 bg-warm-25 px-4 py-3">
                      <label className="block">
                        <div className="flex items-center gap-2 mb-2">
                          <span className="text-sm font-medium text-warm-800">Context</span>
                          <span className="text-xs text-warm-500">Optional</span>
                          <div className="group relative">
                            <HelpCircle className="h-4 w-4 text-warm-400 hover:text-warm-600 cursor-help" />
                            <div className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-3 py-2 bg-gray-900 text-white text-xs rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none whitespace-nowrap z-10">
                              Help the AI understand when and how to use this tool
                              <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900"></div>
                            </div>
                          </div>
                        </div>
                        <textarea
                          rows={2}
                          value={toolContext[tool.id]?.customDescription ?? ''}
                          onChange={e => onContextChange(tool.id, e.target.value)}
                          placeholder="Provide additional context about how this tool should be used..."
                          className="w-full px-3 py-2 border border-warm-300 rounded-md bg-white text-sm resize-none focus:ring-2 focus:ring-warm-500 focus:border-warm-500 transition-colors"
                        />
                      </label>
                    </div>
                  )}

                  {/* Auto-execute checkbox when selected */}
                  {selectedTools[tool.id] && showAutoExecuteToggles && onToggleAutoExecute && (
                    <div className="border-t border-warm-200 bg-warm-25 px-4 py-3">
                      <div className="group relative">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            className="w-4 h-4 text-blue-600 border-warm-300 rounded focus:ring-blue-500 focus:ring-2"
                            checked={toolContext[tool.id]?.autoExecute === true}
                            onChange={() => onToggleAutoExecute(tool.id)}
                          />
                          <span className="text-sm font-medium text-warm-800">Auto-execute</span>
                          <div className="group relative">
                            <HelpCircle className="h-4 w-4 text-warm-400 hover:text-warm-600 cursor-help" />
                            <div className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-3 py-2 bg-gray-900 text-white text-xs rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none whitespace-nowrap z-10">
                              Execute this tool automatically without asking for approval
                              <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900"></div>
                            </div>
                          </div>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      <ToolTestModal
        tool={testModalTool}
        isOpen={isTestModalOpen}
        onClose={() => {
          setIsTestModalOpen(false);
          setTestModalTool(null);
        }}
        onExecuteTool={handleExecuteTool}
      />
    </div>
  );
}
