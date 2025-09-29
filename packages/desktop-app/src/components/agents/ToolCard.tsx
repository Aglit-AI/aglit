import { AgentToolContext } from '@/shared/types/agent-types';
import { MCPTool } from '@/types/toolTypes';

import React, { useState } from 'react';

import { Check, ChevronDown, Play, Settings } from 'lucide-react';

interface ToolCardProps {
  tool: MCPTool;
  isSelected: boolean;
  toolContext?: AgentToolContext;
  showTestButtons: boolean;
  onToggle: () => void;
  onTestTool: () => void;
  onConfigureTool: () => void;
  onToolContextChange: (context: Partial<AgentToolContext>) => void;
  getToolDisplayName: (tool: MCPTool) => string;
  isMandatory?: boolean; // For system tools that cannot be disabled
  disabled?: boolean; // For default agents that cannot be modified
}

export function ToolCard({
  tool,
  isSelected,
  toolContext,
  showTestButtons,
  onToggle,
  onTestTool,
  onConfigureTool,
  onToolContextChange,
  getToolDisplayName,
  isMandatory = false,
  disabled = false,
}: ToolCardProps) {
  const [expandedFlags, setExpandedFlags] = useState(false);

  const renderFlagInput = (flagName: string, flagSchema: any, currentValue: any) => {
    const handleFlagChange = (value: any) => {
      const updatedSecuritySettings = { ...toolContext?.securitySettings, [flagName]: value };
      onToolContextChange({ securitySettings: updatedSecuritySettings });
    };

    switch (flagSchema.type) {
      case 'boolean':
        return (
          <label key={flagName} className="flex items-center justify-between py-2">
            <span className="text-xs text-neutral-700 dark:text-neutral-400 flex-1">
              {flagSchema.description || flagName}
            </span>
            <div className="relative ml-3">
              <input
                type="checkbox"
                className="sr-only"
                checked={currentValue || flagSchema.default || false}
                onChange={e => handleFlagChange(e.target.checked)}
              />
              <div
                className={`w-6 h-3 rounded-full transition-all duration-200 flex items-center cursor-pointer ${
                  currentValue || flagSchema.default
                    ? 'bg-neutral-500'
                    : 'bg-neutral-300 dark:bg-neutral-400'
                }`}
                onClick={() => handleFlagChange(!(currentValue || flagSchema.default))}
              >
                <div
                  className={`w-2 h-2 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                    currentValue || flagSchema.default
                      ? 'transform translate-x-3'
                      : 'transform translate-x-0.5'
                  }`}
                />
              </div>
            </div>
          </label>
        );

      case 'number': {
        const displayValue =
          currentValue !== null && currentValue !== undefined && currentValue !== 0
            ? currentValue.toString()
            : '';

        return (
          <div key={flagName} className="py-2">
            <label className="block text-xs text-neutral-700 dark:text-neutral-400 mb-1">
              {flagSchema.description || flagName}
            </label>
            <input
              type="number"
              value={displayValue}
              onChange={e => {
                const value = e.target.value === '' ? null : Number(e.target.value);
                handleFlagChange(value);
              }}
              className="w-full px-3 py-2 bg-white dark:bg-neutral-50 border border-neutral-200 dark:border-neutral-300 rounded text-xs text-neutral-800 dark:text-neutral-700 placeholder-neutral-400 focus:ring-2 focus:ring-neutral-500/20 focus:border-neutral-500 transition-all duration-200"
              placeholder={flagSchema.description?.includes('leave blank') ? '' : '0'}
            />
          </div>
        );
      }

      case 'array': {
        const arrayValue = currentValue || flagSchema.default || [];
        return (
          <div key={flagName} className="py-2">
            <label className="block text-xs text-neutral-700 dark:text-neutral-400 mb-1">
              {flagSchema.description || flagName}
            </label>
            <textarea
              rows={2}
              value={Array.isArray(arrayValue) ? arrayValue.join(', ') : ''}
              onChange={e => {
                const value = e.target.value
                  .split(',')
                  .map(v => v.trim())
                  .filter(v => v);
                handleFlagChange(value);
              }}
              className="w-full px-3 py-2 bg-white dark:bg-neutral-50 border border-neutral-200 dark:border-neutral-300 rounded text-xs resize-none text-neutral-800 dark:text-neutral-700 placeholder-neutral-400 focus:ring-2 focus:ring-neutral-500/20 focus:border-neutral-500 transition-all duration-200"
              placeholder="Enter comma-separated values"
            />
          </div>
        );
      }

      default:
        return (
          <div key={flagName} className="py-2">
            <label className="block text-xs text-neutral-700 dark:text-neutral-400 mb-1">
              {flagSchema.description || flagName}
            </label>
            <input
              type="text"
              value={currentValue || flagSchema.default || ''}
              onChange={e => handleFlagChange(e.target.value)}
              className="w-full px-3 py-2 bg-white dark:bg-neutral-50 border border-neutral-200 dark:border-neutral-300 rounded text-xs text-neutral-800 dark:text-neutral-700 placeholder-neutral-400 focus:ring-2 focus:ring-neutral-500/20 focus:border-neutral-500 transition-all duration-200"
              placeholder={flagSchema.default || ''}
            />
          </div>
        );
    }
  };

  return (
    <div
      className={`min-w-56 rounded-lg transition-all duration-200 group border flex flex-col ${
        disabled
          ? 'bg-neutral-50/50 dark:bg-neutral-800/20 border-neutral-200 dark:border-neutral-700 opacity-60 cursor-not-allowed'
          : isSelected
          ? 'bg-neutral-100/80 dark:bg-neutral-800/60 border-neutral-300 dark:border-neutral-600 shadow-sm hover:shadow-md ring-1 ring-neutral-300/50 dark:ring-neutral-600/30 cursor-pointer'
          : 'bg-white dark:bg-neutral-50 border-neutral-200 dark:border-neutral-300 hover:border-neutral-300 dark:hover:border-neutral-400 hover:shadow-md cursor-pointer'
      }`}
    >
      {/* Tool header */}
      <div
        className={`flex items-start justify-between p-3 ${isMandatory || disabled ? 'cursor-default' : 'cursor-pointer'}`}
        onClick={isMandatory || disabled ? undefined : onToggle}
      >
        <div className="flex-1 min-w-0 pr-3">
          <div className="flex items-center gap-2">
            <h4
              className={`text-sm font-medium ${
                isSelected || isMandatory
                  ? 'text-neutral-900 dark:text-neutral-100'
                  : 'text-neutral-800 dark:text-neutral-200'
              }`}
            >
              {getToolDisplayName(tool)}
            </h4>
            {isMandatory && (
              <span className="px-1.5 py-0.5 text-xs font-medium bg-blue-100 text-blue-700 rounded">
                Required
              </span>
            )}
          </div>
        </div>

        <div
          className={`flex items-center justify-center w-5 h-5 rounded transition-all duration-200 shrink-0 border-2 ${
            isSelected || isMandatory
              ? isMandatory
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm' // Blue for mandatory
                : 'bg-neutral-700 text-white border-neutral-700 shadow-sm' // Regular selected
              : 'bg-white dark:bg-neutral-100 text-neutral-400 border-neutral-300 dark:border-neutral-400 group-hover:border-neutral-400 dark:group-hover:border-neutral-500'
          }`}
        >
          {(isSelected || isMandatory) && <Check size={12} />}
        </div>
      </div>

      {/* Tool content */}
      <div className="px-3 pb-3 flex flex-col flex-1">
        <div className="flex-1">
          {tool.description && (
            <p className="text-xs leading-relaxed line-clamp-3 mb-2 text-neutral-500 dark:text-neutral-600">
              {tool.description}
            </p>
          )}
        </div>

        {/* Always positioned at bottom */}
        <div className="flex items-center justify-between mt-2">
          <div className="flex items-center gap-2">
            {showTestButtons && (
              <button
                onClick={e => {
                  e.stopPropagation();
                  onTestTool();
                }}
                className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors bg-neutral-900 dark:bg-neutral-800 text-white hover:bg-neutral-800 dark:hover:bg-neutral-700"
                title="Test this tool"
              >
                <Play className="h-3 w-3" />
                Test
              </button>
            )}
            <button
              onClick={e => {
                e.stopPropagation();
                onConfigureTool();
              }}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-600"
              title="Configure this tool"
            >
              <Settings className="h-3 w-3" />
              Configure
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
