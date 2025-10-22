import { AgentToolContext } from '@aglit-ai/types';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { Agent } from '../../../../stores/agentStore';
import { MCPTool } from '../../../../types/toolTypes';
import { AgentToolSelection } from '../shared/AgentToolSelection';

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
  const isSystemAgent = item?.categories?.includes('System') ?? false;
  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Tool Access"
        description="Select the capabilities this agent can call and configure any required context."
      >
        {toolsLoading ? (
          <div className="text-sm text-neutral-500 dark:text-neutral-400">Loading available tools…</div>
        ) : toolsError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            We couldn’t load the tool catalog. Please try again in a moment.
          </div>
        ) : (
          <AgentToolSelection
            tools={allTools}
            selectedTools={selectedTools}
            toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
            onToggleTool={onToggleTool}
            onToolContextChange={onToolContextChange}
            onTestTool={onTestTool}
            showTestButtons={true}
            disabled={isSystemAgent}
            availableDelegationAgents={availableDelegationAgents}
            currentAgentId={item.id}
          />
        )}
        {saveStatus === 'saved' && !isSystemAgent ? (
          <div className="text-xs text-green-600 dark:text-green-400">Saved successfully.</div>
        ) : null}
      </DetailSectionCard>
    </div>
  );
}
