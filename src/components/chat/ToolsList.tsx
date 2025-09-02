import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { MCPTool } from '../../hooks/useTools';
import { getCompanyIcon, getCompanyName } from '../../utils/toolsDisplay';

interface ToolsListProps {
  tools: MCPTool[];
  selectedTools?: Record<string, boolean>;
  contexts?: Record<string, string>;
  autoExecuteTools?: Record<string, boolean>;
  onToggleTool?: (toolName: string) => void;
  onContextChange?: (toolName: string, context: string) => void;
  onToggleAutoExecute?: (toolName: string) => void;
  onClearProvider?: (tools: MCPTool[]) => void;
  showContextInputs?: boolean;
  showAutoExecuteToggles?: boolean;
  className?: string;
}

export function ToolsList({
  tools,
  selectedTools = {},
  contexts = {},
  autoExecuteTools = {},
  onToggleTool,
  onContextChange,
  onToggleAutoExecute,
  onClearProvider,
  showContextInputs = false,
  showAutoExecuteToggles = false,
  className = ""
}: ToolsListProps) {
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>({});

  // Group tools by provider
  const grouped = tools.reduce((acc, tool) => {
    const providerId = tool.providerId || 'other';
    if (!acc[providerId]) {
      acc[providerId] = [];
    }
    acc[providerId].push(tool);
    return acc;
  }, {} as Record<string, MCPTool[]>);

  const toggleProvider = (providerId: string) => {
    setCollapsedProviders(prev => ({
      ...prev,
      [providerId]: !prev[providerId]
    }));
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
            <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
              {providerTools.map(tool => (
                <div key={tool.id} className="px-3 py-3 rounded border hover:bg-warm-200/40">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!!selectedTools[tool.id]}
                      onChange={() => onToggleTool?.(tool.id)}
                      disabled={!onToggleTool}
                    />
                    <div className="flex-1">
                      <div className="text-sm font-medium">{tool.id}</div>
                      {tool.description && (
                        <div className="text-xs text-warm-600 mt-1">{tool.description}</div>
                      )}
                      {tool.category && (
                        <div className="text-xs text-warm-500 mt-1 capitalize">{tool.category}</div>
                      )}
                    </div>
                  </label>
                  {showAutoExecuteToggles && selectedTools[tool.id] && onToggleAutoExecute && (
                    <div className="mt-2 pt-2 border-t border-warm-200">
                      <label className="flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          className="text-xs"
                          checked={!!autoExecuteTools[tool.id]}
                          onChange={() => onToggleAutoExecute(tool.id)}
                        />
                        <span className="text-warm-700">Auto-execute this tool</span>
                        <span className="text-warm-500">(skip manual approval)</span>
                      </label>
                    </div>
                  )}
                  {showContextInputs && selectedTools[tool.id] && onContextChange && (
                    <div className="mt-3">
                      <label className="block text-xs text-warm-700 mb-1">Context</label>
                      <input
                        value={contexts[tool.id] ?? ''}
                        onChange={(e) => onContextChange(tool.id, e.target.value)}
                        placeholder="Optional context for this tool..."
                        className="w-full px-3 py-2 border rounded bg-white border-warm-300 text-sm"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}