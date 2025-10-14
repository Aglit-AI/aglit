import { MCPTool } from '@/types/toolTypes';

import { AgentToolContext } from '@aglit-ai/types';
import { Check, Play, Settings } from 'lucide-react';

interface ToolCardProps {
  tool: MCPTool;
  isSelected: boolean;
  toolContext?: AgentToolContext;
  showTestButtons: boolean;
  showConfigureButton?: boolean;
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
  showTestButtons,
  showConfigureButton = true,
  onToggle,
  onTestTool,
  onConfigureTool,
  isMandatory = false,
  disabled = false,
}: ToolCardProps) {
  return (
    <div
      className={`rounded-lg transition-all duration-200 group border flex flex-col ${
        disabled
          ? 'bg-neutral-50/50 dark:bg-neutral-800/20 border-neutral-200 dark:border-neutral-700 opacity-60 cursor-not-allowed'
          : isSelected
            ? 'bg-neutral-100/80 dark:bg-neutral-700/60 border-neutral-300 dark:border-neutral-500 shadow-sm hover:shadow-md ring-1 ring-neutral-300/50 dark:ring-neutral-500/40 cursor-pointer'
            : 'bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-700 hover:border-neutral-300 dark:hover:border-neutral-600 hover:shadow-md cursor-pointer'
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
                  : 'text-neutral-800 dark:text-neutral-100'
              }`}
            >
              {tool.displayName || tool.name}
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
            <p className="text-xs leading-relaxed line-clamp-3 mb-2 text-neutral-500 dark:text-neutral-400">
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
            {showConfigureButton && (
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
