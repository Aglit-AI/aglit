import { ChangeEvent, Fragment } from 'react';

import { SampleUtteranceConfig } from '@aglit-ai/types';
import { StringListEditor } from '@aglit-ai/shared-ui';
import { Popover, Transition } from '@headlessui/react';
import { Settings2 } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import type { Agent, AgentToolContext } from '../../../../stores/agentStore';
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
  toolTimeoutSeconds: number | null;
  onToolTimeoutChange: (value: number | null) => void;
}

const MIN_TOOL_TIMEOUT_SECONDS = 5;
const MAX_TOOL_TIMEOUT_SECONDS = 1800; // 30 minutes
const CUSTOM_TOOL_PROVIDER_ID = 'custom';

const normalizeSampleUtterances = (values: string[]): SampleUtteranceConfig[] => {
  const seen = new Set<string>();
  const normalized: SampleUtteranceConfig[] = [];
  values.forEach(value => {
    if (typeof value !== 'string') {
      return;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push({ utterance: trimmed });
  });
  return normalized;
};

const extractUtteranceStrings = (configs: SampleUtteranceConfig[]): string[] => {
  return configs.map(config => config.utterance);
};

const normalizeSpokenOverview = (value: string): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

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
  onSave: _onSave,
  onRevert: _onRevert,
  saveStatus,
  availableDelegationAgents,
  requireApproval,
  requireReason,
  onRequireApprovalChange,
  onRequireReasonChange,
  toolTimeoutSeconds,
  onToolTimeoutChange,
}: ToolsTabProps) {
  const isSystemAgent = item?.categories?.includes('System') ?? false;
  const selectedToolList = allTools.filter(tool => selectedTools[tool.id]);
  const selectedCustomTools = selectedToolList.filter(
    tool => tool.providerId === CUSTOM_TOOL_PROVIDER_ID
  );

  const handleTimeoutInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const rawValue = event.target.value;
    if (rawValue === '') {
      onToolTimeoutChange(null);
      return;
    }
    const parsed = Number(rawValue);
    if (Number.isNaN(parsed)) {
      return;
    }
    const clamped = Math.min(MAX_TOOL_TIMEOUT_SECONDS, Math.max(MIN_TOOL_TIMEOUT_SECONDS, parsed));
    onToolTimeoutChange(clamped);
  };

  const settingsMenu = (
    <Popover className="relative">
      {({ open }: { open: boolean }) => (
        <>
          <Popover.Button
            type="button"
            aria-label="Tool access settings"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700/60 text-slate-300 transition focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-1 focus:ring-offset-slate-950 ${
              open
                ? 'bg-slate-900 text-white'
                : 'bg-slate-950 hover:border-slate-500 hover:text-slate-50'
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
            <Popover.Panel className="absolute right-0 z-20 mt-2 w-80 origin-top-right">
              <DetailSectionCard
                title="Tool Access Controls"
                description="Choose how this agent requests approval before running tools."
                className="shadow-xl ring-1 ring-slate-800/80 bg-slate-950/90"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-700/70 bg-slate-950/60 px-3 py-2">
                    <div className="flex-1">
                      <p className="text-sm font-medium text-slate-100">Approval for Risky Tools</p>
                      <p className="text-xs text-slate-400">
                        Pause execution and ask for a human decision before running tools that could
                        modify files, exfiltrate data, or trigger new agents.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={requireApproval}
                      onClick={() => onRequireApprovalChange(!requireApproval)}
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                        requireApproval ? 'bg-emerald-500' : 'bg-slate-700'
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
                        ? 'border-slate-600/60 bg-slate-950/60'
                        : 'border-slate-700/70 bg-slate-950/30 opacity-60'
                    }`}
                  >
                    <div className="flex-1">
                      <p className="text-sm font-medium text-slate-100">Ask for a reason</p>
                      <p className="text-xs text-slate-400">
                        Show the agent’s explanation alongside approval requests.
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
                        requireReason ? 'bg-emerald-500' : 'bg-slate-700/80'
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

                  <div className="space-y-2 rounded-lg border border-slate-700/70 px-3 py-2 bg-slate-950/60">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1">
                        <p className="text-sm font-medium text-slate-100">Tool timeout</p>
                        <p className="text-xs text-slate-400">
                          Abort tools that run longer than this limit to keep sessions responsive.
                          Leave blank for no timeout.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={MIN_TOOL_TIMEOUT_SECONDS}
                          max={MAX_TOOL_TIMEOUT_SECONDS}
                          step={1}
                          value={toolTimeoutSeconds ?? ''}
                          onChange={handleTimeoutInputChange}
                          className="w-20 rounded-md border border-slate-700/70 bg-slate-950/70 px-2 py-1 text-sm text-slate-100 shadow-sm transition focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                        <span className="text-xs font-medium text-slate-400">sec</span>
                      </div>
                    </div>
                  </div>
                </div>
              </DetailSectionCard>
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
        headerRight={settingsMenu}
      >
        {toolsLoading ? (
          <div className="text-sm text-slate-400">Loading available tools…</div>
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
            requireApproval={requireApproval}
            requireReason={requireReason}
          />
        )}
        {saveStatus === 'saved' && !isSystemAgent ? (
          <div className="text-xs text-green-600 dark:text-green-400">Saved successfully.</div>
        ) : null}
      </DetailSectionCard>

      <DetailSectionCard
        title="Tool Shortcuts"
        description="Exact phrases that instantly trigger a selected custom tool, with an optional spoken overview."
      >
        {isSystemAgent ? (
          <div className="text-sm text-slate-400">Shortcuts are disabled for system agents.</div>
        ) : selectedToolList.length === 0 ? (
          <div className="text-sm text-slate-400">
            Select a tool above to add shortcut phrases.
          </div>
        ) : selectedCustomTools.length === 0 ? (
          <div className="text-sm text-slate-400">
            Shortcuts are only available for custom tools right now.
          </div>
        ) : (
          <div className="space-y-4">
            {selectedCustomTools.map(tool => {
              const context = toolIdToAgentSpecificToolContext[tool.id] || {};
              const values = Array.isArray(context.sampleUtterances)
                ? extractUtteranceStrings(context.sampleUtterances)
                : [];
              const helpText = 'Matches are case-insensitive and require an exact phrase match.';
              const spokenOverview =
                typeof context.spokenOverview === 'string' ? context.spokenOverview : '';
              const spokenHelpText =
                'Optional. If speech is enabled, the agent will say this before running the shortcut.';

              return (
                <div
                  key={tool.id}
                  className="rounded-xl border border-slate-800/60 bg-slate-950/40 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-slate-100">
                        {tool.displayName || tool.name}
                      </p>
                      {tool.description ? (
                        <p className="text-xs text-slate-400 mt-1">{tool.description}</p>
                      ) : null}
                    </div>
                    <span className="text-xs text-slate-500 font-mono">{tool.id}</span>
                  </div>
                  <div className="mt-3">
                    <StringListEditor
                      values={values}
                      onChange={nextValues => {
                        const normalized = normalizeSampleUtterances(nextValues);
                        onToolContextChange(tool.id, {
                          sampleUtterances: normalized.length > 0 ? normalized : undefined,
                        });
                      }}
                      placeholder="e.g. Start local dev"
                      addPlaceholder="Add a phrase"
                      addButtonLabel="Add phrase"
                      helpText={helpText}
                      variant="preview"
                    />
                  </div>
                  <div className="mt-4">
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Spoken overview (optional)
                    </label>
                    <textarea
                      rows={2}
                      value={spokenOverview}
                      onChange={event => {
                        const normalized = normalizeSpokenOverview(event.target.value);
                        onToolContextChange(tool.id, { spokenOverview: normalized });
                      }}
                      placeholder="e.g. Starting local dev now."
                      className="mt-1 w-full rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                    <p className="mt-1 text-xs text-slate-400">{spokenHelpText}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
}
