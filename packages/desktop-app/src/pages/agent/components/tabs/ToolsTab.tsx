import React from 'react';
import { Wrench } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { GradientButton } from '../../../../components/universal/GradientButton';
import { Agent } from '../../../../stores/agentStore';
import { AgentToolSelection } from '../../../../components/agents/AgentToolSelection';
import { MCPTool } from '../../../../types/toolTypes';
import { AgentToolContext } from '@aglit-ai/types';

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
  availableDelegationAgents: Array<{ id: string; name: string }>;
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
  availableDelegationAgents,
}: ToolsTabProps) {
  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="py-4 sm:py-6 space-y-6">
        <AgentToolSelection
          tools={allTools}
          selectedTools={selectedTools}
          toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
          onToggleTool={onToggleTool}
          onToolContextChange={onToolContextChange}
          onTestTool={onTestTool}
          showTestButtons={true}
          disabled={item?.isDefault || false}
          availableDelegationAgents={availableDelegationAgents}
          currentAgentId={item.id}
        />
      </div>
    </div>
  );
}
