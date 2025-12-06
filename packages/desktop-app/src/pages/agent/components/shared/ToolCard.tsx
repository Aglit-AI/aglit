import { MCPTool } from '@/types/toolTypes';

import React from 'react';

import { AgentToolContext } from '@aglit-ai/types';
import {
  Check,
  Earth as Globe,
  Monitor,
  Play,
  Settings,
  ShieldCheck,
  ShieldOff,
  Terminal,
} from 'lucide-react';

// Get icon for tool based on categories/provider
const getToolCategoryIcon = (tool: MCPTool): React.ReactNode => {
  const categories = (tool.categories ?? []).map(c => c.toLowerCase());
  const toolId = (tool.id || '').toLowerCase();

  // Check provider from tool ID (e.g., p1_browser_*, p1_terminal_*, p1_desktop_*)
  if (toolId.includes('browser') || categories.includes('browser')) {
    return <Globe className="h-4 w-4 shrink-0 text-blue-400" />;
  }
  if (
    toolId.includes('terminal') ||
    toolId.includes('shell') ||
    categories.includes('terminal') ||
    categories.includes('shell')
  ) {
    return <Terminal className="h-4 w-4 shrink-0 text-green-400" />;
  }
  if (
    toolId.includes('desktop') ||
    toolId.includes('app') ||
    categories.includes('desktop') ||
    categories.includes('app')
  ) {
    return <Monitor className="h-4 w-4 shrink-0 text-purple-400" />;
  }

  // Default to app icon
  return <Monitor className="h-4 w-4 shrink-0 text-purple-400" />;
};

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
  requireApproval?: boolean;
  onViewTool?: (() => void) | undefined;
}

const MAX_TOOL_DESCRIPTION_CHARS = 200;

export function ToolCard({
  tool,
  isSelected,
  toolContext,
  showTestButtons,
  showConfigureButton = true,
  onToggle,
  onTestTool,
  onConfigureTool,
  onToolContextChange,
  isMandatory = false,
  disabled = false,
  requireApproval: _requireApproval = false,
}: ToolCardProps) {
  // Approval is required when autoExecute is explicitly false
  const approvalEnabled = toolContext?.autoExecute === false;
  const approvalActive = toolContext?.x_aglit_ai_requires_approval === true;
  const reasonValue = toolContext?.x_aglit_ai_tool_reason;
  const reasonHint =
    typeof reasonValue === 'string' && reasonValue.trim().length > 0 ? reasonValue.trim() : null;

  const handleToggleApproval = () => {
    if (approvalEnabled) {
      // Disable approval - set autoExecute to true and remove approval flag
      onToolContextChange({
        autoExecute: true,
        x_aglit_ai_requires_approval: undefined,
      });
    } else {
      // Enable approval - set autoExecute to false and set approval flag
      onToolContextChange({
        autoExecute: false,
        x_aglit_ai_requires_approval: true,
      });
    }
  };

  const descriptionSections: string[] = [];

  if (tool.description) {
    const desc = tool.description.trim();
    const truncated =
      desc.length > MAX_TOOL_DESCRIPTION_CHARS
        ? `${desc.slice(0, MAX_TOOL_DESCRIPTION_CHARS).trimEnd()}…`
        : desc;
    descriptionSections.push(truncated);
  }

  if (approvalActive) {
    descriptionSections.push(
      'Flag calls that could be destructive or write data by setting `x_aglit_ai_requires_approval` to `true`.'
    );
  }

  if (reasonHint) {
    descriptionSections.push(`When requesting approval this tool should explain: "${reasonHint}".`);
  }

  return (
    <div
      className={`rounded-lg transition-all duration-200 group border flex flex-col ${
        disabled
          ? 'bg-slate-950/50 border-slate-700/70 opacity-60 cursor-not-allowed'
          : isSelected
            ? 'bg-slate-900/60 border-slate-600/70 shadow-sm hover:shadow-md ring-1 ring-neutral-300/50 dark:ring-neutral-500/40 cursor-pointer'
            : 'bg-slate-950/60 border-slate-700/60 hover:border-neutral-300 dark:hover:border-neutral-600 hover:shadow-md cursor-pointer'
      }`}
    >
      {/* Tool header */}
      <div
        className={`flex items-start justify-between p-3 ${isMandatory || disabled ? 'cursor-default' : 'cursor-pointer'}`}
        onClick={isMandatory || disabled ? undefined : onToggle}
      >
        <div className="flex-1 min-w-0 pr-3">
          <div className="flex items-center gap-2">
            {getToolCategoryIcon(tool)}
            <h4
              className={`text-sm font-medium ${
                isSelected || isMandatory ? 'text-slate-100' : 'text-slate-200'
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
                : 'bg-slate-700 text-white border-slate-600 shadow-sm' // Regular selected
              : 'bg-slate-950/60 text-slate-500 border-slate-700 group-hover:border-neutral-400 dark:group-hover:border-neutral-500'
          }`}
        >
          {(isSelected || isMandatory) && <Check size={12} />}
        </div>
      </div>

      {/* Tool content */}
      <div className="px-3 pb-3 flex flex-col flex-1">
        <div className="flex-1">
          {descriptionSections.length > 0 && (
            <div className="space-y-1.5 mb-2">
              {descriptionSections.map((section, index) => (
                <p
                  key={index}
                  className="text-xs leading-relaxed text-slate-400"
                  title={index === 0 && tool.description ? tool.description : undefined}
                >
                  {section}
                </p>
              ))}
            </div>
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
                className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors bg-slate-900 text-white hover:bg-slate-800"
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
                className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors bg-slate-900 text-slate-200 hover:bg-slate-800"
                title="Configure this tool"
              >
                <Settings className="h-3 w-3" />
                Configure
              </button>
            )}
            {!disabled && (
              <button
                onClick={e => {
                  e.stopPropagation();
                  handleToggleApproval();
                }}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                  approvalEnabled
                    ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-900/60'
                    : 'bg-slate-900 text-slate-200 hover:bg-slate-800'
                }`}
                title={
                  approvalEnabled ? 'Disable approval requirement' : 'Enable approval requirement'
                }
              >
                {approvalEnabled ? (
                  <>
                    <ShieldCheck className="h-3 w-3" />
                    Approval On
                  </>
                ) : (
                  <>
                    <ShieldOff className="h-3 w-3" />
                    Approval Off
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
