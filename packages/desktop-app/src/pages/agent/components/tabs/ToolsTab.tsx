import { useTypedTranslation } from '@/i18n';

import { ChangeEvent, Fragment } from 'react';

import { Popover, Transition } from '@headlessui/react';
import { Settings2 } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import type { Agent, AgentToolContext } from '../../../../stores/agentStore';
import { MCPTool } from '../../../../types/toolTypes';
import { AgentToolSelection } from '../shared/AgentToolSelection';

interface ToolsTabProps {
  item: Agent;
  readOnly?: boolean;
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

export function ToolsTab({
  item,
  readOnly,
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
  const { t } = useTypedTranslation();
  const isSystemAgent = (item?.categories?.includes('System') ?? false) || readOnly === true;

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
            aria-label={t('agents.toolsTab.settingsAriaLabel')}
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
                title={t('agents.toolsTab.controls.title')}
                description={t('agents.toolsTab.controls.description')}
                className="shadow-xl ring-1 ring-slate-800/80 bg-slate-950/90"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-700/70 bg-slate-950/60 px-3 py-2">
                    <div className="flex-1">
                      <p className="text-sm font-medium text-slate-100">
                        {t('agents.toolsTab.controls.riskyApproval.title')}
                      </p>
                      <p className="text-xs text-slate-400">
                        {t('agents.toolsTab.controls.riskyApproval.description')}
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('agents.toolsTab.controls.askReason.title')}
                      </p>
                      <p className="text-xs text-slate-400">
                        {t('agents.toolsTab.controls.askReason.description')}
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
                        <p className="text-sm font-medium text-slate-100">
                          {t('agents.toolsTab.controls.timeout.title')}
                        </p>
                        <p className="text-xs text-slate-400">
                          {t('agents.toolsTab.controls.timeout.description')}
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
                        <span className="text-xs font-medium text-slate-400">
                          {t('agents.toolsTab.controls.timeout.unit')}
                        </span>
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
        title={t('agents.toolsTab.title')}
        description={t('agents.toolsTab.description')}
        headerRight={settingsMenu}
      >
        {toolsLoading ? (
          <div className="text-sm text-slate-400">{t('agents.toolsTab.loadingTools')}</div>
        ) : toolsError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            {t('agents.toolsTab.loadError')}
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
          <div className="text-xs text-green-600 dark:text-green-400">
            {t('agents.toolsTab.savedSuccess')}
          </div>
        ) : null}
      </DetailSectionCard>
    </div>
  );
}
