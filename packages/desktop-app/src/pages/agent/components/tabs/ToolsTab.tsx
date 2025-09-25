import React from 'react';
import { Wrench } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { GradientButton } from '../../../../components/universal/GradientButton';
import { Agent } from '../../../../stores/agentStore';
import { AgentToolSelection } from '../../../../components/agents/AgentToolSelection';
import { MCPTool } from '../../../../types/toolTypes';
import { AgentToolContext } from '../../../../../shared/types/agent-types';

interface ToolsTabProps {
  item: Agent;
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
  onToggleTool: (toolId: string) => void;
  onToolContextChange: (toolId: string, context: Partial<AgentToolContext>) => void;
  onTestTool: (tool: MCPTool) => Promise<any>;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
}

export function ToolsTab({
  item,
  allTools,
  toolsLoading,
  toolsError,
  selectedTools,
  toolIdToAgentSpecificToolContext,
  onToggleTool,
  onToolContextChange,
  onTestTool,
  onSave,
  onRevert,
  saveStatus,
}: ToolsTabProps) {
  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <h3 className={typography.sectionHeader}>
          <Wrench size={20} className="text-green-500" />
          Tool Configuration
        </h3>
        <p className={typography.small}>
          Configure which tools this agent can access and customize their behavior
        </p>

        <AgentToolSelection
          tools={allTools}
          selectedTools={selectedTools}
          toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
          onToggleTool={onToggleTool}
          onToolContextChange={onToolContextChange}
          onTestTool={onTestTool}
          showTestButtons={true}
        />

        {/* Save/Revert Actions */}
        <div className="flex items-center gap-3 pt-4 border-t border-neutral-200 dark:border-neutral-700">
          <GradientButton
            onClick={onSave}
            disabled={saveStatus === 'saving'}
            variant="primary-light"
            size="sm"
          >
            {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : 'Save Changes'}
          </GradientButton>
          <button
            onClick={onRevert}
            disabled={saveStatus === 'saving'}
            className="px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
          >
            Revert
          </button>
        </div>
      </div>
    </div>
  );
}