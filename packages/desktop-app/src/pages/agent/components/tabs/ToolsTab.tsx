import { Fragment } from 'react';

import { Popover, Transition } from '@headlessui/react';
import { AgentToolContext } from '@aglit-ai/types';
import { Settings2 } from 'lucide-react';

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
  requireApproval: boolean;
  requireReason: boolean;
  onRequireApprovalChange: (value: boolean) => void;
  onRequireReasonChange: (value: boolean) => void;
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
  requireApproval,
  requireReason,
  onRequireApprovalChange,
  onRequireReasonChange,
}: ToolsTabProps) {
  const isSystemAgent = item?.categories?.includes('System') ?? false;

  const settingsMenu = (
    <Popover className="relative">
      {({ open }) => (
        <>
          <Popover.Button
            type="button"
            aria-label="Tool access settings"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition focus:outline-none focus:ring-2 focus:ring-neutral-500 focus:ring-offset-1 dark:border-neutral-700 dark:text-neutral-400 dark:focus:ring-neutral-400 ${
              open
                ? 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'
                : 'bg-white hover:border-neutral-300 hover:text-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-600 dark:hover:text-neutral-200'
            }`}
          >
            <Settings2 className="h-4 w-4" />
          </Popover.Button>
          <Transition
            as={Fragment}
            enter="transition ease-out duration-150"
            enterFrom="opacity-0 translate-y-1"
            enterTo="opacity-100 translate-y-0"
            leave="transition ease-in duration-100"
            leaveFrom="opacity-100 translate-y-0"
            leaveTo="opacity-0 translate-y-1"
          >
            <Popover.Panel className="absolute right-0 z-20 mt-2 w-72 origin-top-right rounded-xl border border-neutral-200 bg-white p-4 shadow-xl ring-1 ring-black/5 dark:border-neutral-700 dark:bg-neutral-900">
              <div className="space-y-4">
                <div>
                  <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                    Tool Access Settings
                  </h4>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    Configure how this agent requests approval when using tools.
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1">
                      <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        Require approval
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Prompt users to approve potentially dangerous tool calls.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={requireApproval}
                      onClick={() => onRequireApprovalChange(!requireApproval)}
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                        requireApproval ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-700'
                      } cursor-pointer`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          requireApproval ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  <div
                    className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 ${
                      requireApproval
                        ? 'border-transparent bg-neutral-50 dark:bg-neutral-800/60'
                        : 'border-dashed border-neutral-200 bg-transparent dark:border-neutral-700/80'
                    }`}
                  >
                    <div className="flex-1">
                      <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        Ask for a reason
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Show the agent’s explanation alongside the approval request.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={requireReason}
                      aria-disabled={!requireApproval}
                      onClick={() => {
                        if (requireApproval) {
                          onRequireReasonChange(!requireReason);
                        }
                      }}
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                        !requireApproval
                          ? 'cursor-not-allowed bg-neutral-200 dark:bg-neutral-700'
                          : requireReason
                            ? 'cursor-pointer bg-emerald-500'
                            : 'cursor-pointer bg-neutral-300 dark:bg-neutral-700'
                      }`}
                      disabled={!requireApproval}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          requireReason ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>
            </Popover.Panel>
          </Transition>
        </>
      )}
    </Popover>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Tool Access"
        description="Select the capabilities this agent can call and configure any required context."
        headerRight={isSystemAgent ? null : settingsMenu}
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
