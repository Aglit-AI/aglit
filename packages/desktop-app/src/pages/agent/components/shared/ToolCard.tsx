import { MCPTool } from '@/types/toolTypes';

import { AgentToolContext } from '@aglit-ai/types';
import { Check, Play, Settings, ShieldCheck, ShieldOff } from 'lucide-react';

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
  requireReason?: boolean;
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
  requireReason: _requireReason = false,
}: ToolCardProps) {
  // Approval is required when autoExecute is explicitly false
  const approvalEnabled = toolContext?.autoExecute === false;
  const approvalActive = toolContext?.x_aglit_ai_requires_approval === true;
  const reasonValue = toolContext?.x_aglit_ai_tool_reason;
  const reasonActive = (() => {
    if (typeof reasonValue === 'string') {
      return reasonValue.trim().length > 0;
    }
    if (typeof reasonValue === 'boolean') {
      return reasonValue;
    }
    return false;
  })();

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

  if (reasonActive) {
    descriptionSections.push(
      'The model MUST populate `x_aglit_ai_tool_reason` with a clear justification when requesting approval.'
    );
  }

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
          {descriptionSections.length > 0 && (
            <div className="space-y-1.5 mb-2">
              {descriptionSections.map((section, index) => (
                <p
                  key={index}
                  className="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400"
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
            {!disabled && (
              <button
                onClick={e => {
                  e.stopPropagation();
                  handleToggleApproval();
                }}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                  approvalEnabled
                    ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-900/60'
                    : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-600'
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
