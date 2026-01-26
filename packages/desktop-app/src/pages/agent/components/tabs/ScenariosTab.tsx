import { useCallback, useEffect, useMemo, useState } from 'react';

import type { AgentScenario } from '@aglit-ai/types';
import { Check, Plus, Trash2 } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import type { ChatUIMode } from '../../../../components/chat/dialog/types';
import { useToast } from '../../../../hooks/useToast';
import { executeTool } from '../../../../hooks/useToolsAPI';
import type { ApiAgent } from '../../../../types/api';
import { encodeScenarioContext } from '../../../../utils/scenarios';

type ScenarioContextEntry = { id: string; key: string; value: string };

const SCENARIO_CONTEXT_PRESETS: Record<string, Record<string, string>> = {
  // Intentionally empty: default scenarios are generic. Leave this map empty so users fill variables.
};

const buildScenarioContextTemplate = (scenario: AgentScenario): string => {
  const preset = SCENARIO_CONTEXT_PRESETS[scenario.id];
  if (preset) {
    return JSON.stringify(preset, null, 2);
  }
  const variables =
    scenario.variables && typeof scenario.variables === 'object' ? scenario.variables : undefined;
  if (variables && Object.keys(variables).length > 0) {
    return JSON.stringify(variables, null, 2);
  }
  return JSON.stringify({ name: scenario.name }, null, 2);
};

const createEntryId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const parseTemplateToEntries = (scenario: AgentScenario): ScenarioContextEntry[] => {
  const template = buildScenarioContextTemplate(scenario);
  let parsed: Record<string, unknown> = {};
  try {
    const json = JSON.parse(template);
    parsed = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  const entries = Object.entries(parsed).map(([key, value]) => ({
    id: createEntryId(),
    key,
    value: value === undefined || value === null ? '' : String(value),
  }));
  if (entries.length === 0) {
    return [{ id: createEntryId(), key: '', value: '' }];
  }
  return entries;
};

const entriesToObject = (entries: ScenarioContextEntry[]): Record<string, string> => {
  return entries.reduce<Record<string, string>>((acc, entry) => {
    const trimmedKey = entry.key.trim();
    if (!trimmedKey) return acc;
    acc[trimmedKey] = entry.value;
    return acc;
  }, {});
};

interface ScenariosTabProps {
  agent?: ApiAgent | null;
  agentId?: string | null;
  publicChatUrl?: string;
  isPublicChatPublished?: boolean;
  onLaunchAgent?: (
    agentId: string,
    message?: string,
    mode?: ChatUIMode,
    windowed?: boolean
  ) => void;
  onLaunchScenario?: (agentId: string, scenario: AgentScenario, context?: string | null) => void;
  disableScenarioLaunch?: boolean;
}

export function ScenariosTab({
  agent,
  agentId,
  publicChatUrl = '',
  isPublicChatPublished = false,
  onLaunchAgent,
  onLaunchScenario,
  disableScenarioLaunch = false,
}: ScenariosTabProps) {
  const toast = useToast();
  const scenarios = Array.isArray(agent?.scenarios) ? (agent?.scenarios as AgentScenario[]) : [];
  const scenarioContextDefaults = useMemo(() => {
    const mapping: Record<string, ScenarioContextEntry[]> = {};
    scenarios.forEach(scenario => {
      mapping[scenario.id] = parseTemplateToEntries(scenario);
    });
    return mapping;
  }, [scenarios]);
  const [scenarioContexts, setScenarioContexts] = useState<Record<string, ScenarioContextEntry[]>>({
    ...scenarioContextDefaults,
  });
  const [scenarioPage, setScenarioPage] = useState(0);
  const pageSize = 4;
  const totalScenarioPages = Math.max(1, Math.ceil(scenarios.length / pageSize));
  const paginatedScenarios = scenarios.slice(
    scenarioPage * pageSize,
    scenarioPage * pageSize + pageSize
  );
  const getScenarioEntries = useCallback(
    (scenario: AgentScenario): ScenarioContextEntry[] =>
      scenarioContexts[scenario.id] ??
      scenarioContextDefaults[scenario.id] ?? [{ id: createEntryId(), key: '', value: '' }],
    [scenarioContextDefaults, scenarioContexts]
  );

  useEffect(() => {
    setScenarioContexts(prev => {
      const next = { ...prev };
      let changed = false;
      scenarios.forEach(scenario => {
        if (!next[scenario.id]) {
          next[scenario.id] = parseTemplateToEntries(scenario);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [scenarios]);

  const handleOpenScenarioDirectory = async (scenario: AgentScenario) => {
    if (!scenario.toolId) {
      toast.error('Scenario is missing a toolId to open.');
      return;
    }
    const result = await executeTool({
      toolName: 'p1_tool',
      args: { action: 'open_directory', toolId: scenario.toolId },
      x_aglit_ai_tool_reason: `UI: Open scenario ${scenario.name}`,
      hiddenFromConversation: true,
    });
    if (!result.success) {
      toast.error(result.error || 'Failed to open scenario files');
    }
  };

  const handleScenarioContextChange = (
    scenarioId: string,
    entryId: string,
    field: 'key' | 'value',
    value: string
  ) => {
    setScenarioContexts(prev => {
      const existing = prev[scenarioId] ?? scenarioContextDefaults[scenarioId] ?? [];
      const nextEntries = existing.map(entry =>
        entry.id === entryId ? { ...entry, [field]: value } : entry
      );
      return {
        ...prev,
        [scenarioId]: nextEntries,
      };
    });
  };

  const handleAddScenarioContextRow = (scenarioId: string) => {
    setScenarioContexts(prev => ({
      ...prev,
      [scenarioId]: [
        ...(prev[scenarioId] ?? scenarioContextDefaults[scenarioId] ?? []),
        { id: createEntryId(), key: '', value: '' },
      ],
    }));
  };

  const handleRemoveScenarioContextRow = (scenarioId: string, entryId: string) => {
    setScenarioContexts(prev => {
      const nextEntries = (prev[scenarioId] ?? scenarioContextDefaults[scenarioId] ?? []).filter(
        entry => entry.id !== entryId
      );
      return {
        ...prev,
        [scenarioId]:
          nextEntries.length > 0 ? nextEntries : [{ id: createEntryId(), key: '', value: '' }],
      };
    });
  };

  const handleResetScenarioContext = (scenario: AgentScenario) => {
    setScenarioContexts(prev => ({
      ...prev,
      [scenario.id]: parseTemplateToEntries(scenario),
    }));
  };

  const parseScenarioContext = useCallback(
    (scenario: AgentScenario): { parsed: Record<string, string>; serialized: string } => {
      const entries = getScenarioEntries(scenario);
      const parsed = entriesToObject(entries);
      const serialized = JSON.stringify(parsed, null, 2);
      return { parsed, serialized };
    },
    [getScenarioEntries]
  );

  const buildScenarioUrl = async (scenario: AgentScenario): Promise<string | null> => {
    if (!publicChatUrl) {
      toast.error('Publish this agent to share or launch a scenario.');
      return null;
    }
    const contextResult = parseScenarioContext(scenario);
    const encodedContext = encodeScenarioContext(contextResult.parsed);
    if (!encodedContext) {
      toast.error('Unable to encode scenario context.');
      return null;
    }
    let url: URL;
    try {
      url = new URL(publicChatUrl);
    } catch {
      toast.error('Public chat URL is invalid.');
      return null;
    }
    url.searchParams.set('sceenario', scenario.id);
    url.searchParams.set('scenarioId', scenario.id);
    url.searchParams.set('context', encodedContext);
    return url.toString();
  };

  const handleLaunchScenario = async (scenario: AgentScenario) => {
    const contextResult = parseScenarioContext(scenario);
    const resolvedContext = contextResult.serialized || null;

    if (onLaunchScenario && agentId) {
      onLaunchScenario(agentId, scenario, resolvedContext);
      return;
    }

    if (onLaunchAgent && agentId) {
      onLaunchAgent(agentId, `Run scenario: ${scenario.name}`, 'voice', true);
      return;
    }

    const url = await buildScenarioUrl(scenario);
    if (!url) return;
    window.open(url, '_blank', 'noreferrer');
  };

  const renderScenariosCard = () => (
    <div className="rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">Scenarios</h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Scripted demos powered by SDK + custom tools. Launch them here or share with context.
          </p>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {scenarios.length} configured
        </span>
      </div>

      {scenarios.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-slate-300/70 bg-slate-50/70 px-3 py-2 text-xs text-slate-500 dark:border-slate-700/60 dark:bg-slate-800/60 dark:text-slate-400">
          No scenarios yet. Attach a scenario to this agent to reuse previous tool runs as a guided
          demo.
        </p>
      ) : (
        <div className="mt-4 overflow-hidden rounded-xl border border-slate-200/70 bg-white/80 shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-700">
              <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
                <tr>
                  <th className="px-3 py-2 text-left w-[360px]">Scenario</th>
                  <th className="px-3 py-2 text-left w-[240px]">Context</th>
                  <th className="px-3 py-2 text-center w-[90px]">Visible</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {paginatedScenarios.map(scenario => {
                  const contextEntries = getScenarioEntries(scenario);
                  const showInDropdown = (scenario as any).isVisibleInDropdown !== false;

                  return (
                    <tr key={scenario.id} className="align-top">
                      <td className="px-3 py-3">
                        <div className="flex flex-col gap-2">
                          <span className="text-base font-semibold text-slate-900 dark:text-white">
                            {scenario.name}
                          </span>
                          <span className="text-sm text-slate-600 dark:text-slate-300">
                            {scenario.description ||
                              'Runs a scripted tool sequence for this agent.'}
                          </span>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <GradientButton
                              variant="primary-light"
                              size="sm"
                              onClick={() => void handleLaunchScenario(scenario)}
                              title="Run this scripted demo now"
                              disabled={disableScenarioLaunch || !scenario.toolId}
                            >
                              Launch
                            </GradientButton>
                            <GradientButton
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleOpenScenarioDirectory(scenario)}
                              disabled={!scenario.toolId}
                            >
                              Open files
                            </GradientButton>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 w-[240px]">
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-3">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-300">
                              Context
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAddScenarioContextRow(scenario.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300/70 bg-white/90 px-2 py-1 text-[11px] font-medium text-slate-600 shadow-sm transition hover:border-sky-300 hover:text-sky-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-sky-500 dark:hover:text-sky-300"
                            >
                              <Plus className="h-3 w-3" />
                              Add row
                            </button>
                            <button
                              className="text-[11px] font-medium text-sky-600 hover:text-sky-500 dark:text-sky-300 dark:hover:text-sky-200"
                              onClick={() => handleResetScenarioContext(scenario)}
                              type="button"
                            >
                              Reset
                            </button>
                          </div>
                          <div className="flex flex-col gap-2">
                            {contextEntries.map(entry => (
                              <div key={entry.id} className="flex items-center gap-2">
                                <input
                                  value={entry.key}
                                  onChange={event =>
                                    handleScenarioContextChange(
                                      scenario.id,
                                      entry.id,
                                      'key',
                                      event.target.value
                                    )
                                  }
                                  placeholder="key"
                                  className="w-32 rounded-md border border-slate-200 bg-white/90 px-2 py-1 text-xs font-mono text-slate-800 shadow-sm outline-none transition focus:border-sky-400 focus:ring-1 focus:ring-sky-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-sky-400"
                                />
                                <input
                                  value={entry.value}
                                  onChange={event =>
                                    handleScenarioContextChange(
                                      scenario.id,
                                      entry.id,
                                      'value',
                                      event.target.value
                                    )
                                  }
                                  placeholder="value"
                                  className="flex-1 rounded-md border border-slate-200 bg-white/90 px-2 py-1 text-xs font-mono text-slate-800 shadow-sm outline-none transition focus:border-sky-400 focus:ring-1 focus:ring-sky-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-sky-400"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleRemoveScenarioContextRow(scenario.id, entry.id)
                                  }
                                  className="flex items-center gap-1 rounded-md border border-transparent px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:border-red-200 hover:text-red-500 dark:text-slate-400 dark:hover:border-red-400/60 dark:hover:text-red-300"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  Remove
                                </button>
                              </div>
                            ))}
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Encoded into the share link and passed to <code>env.CONTEXT</code>.
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 w-[90px] align-top text-center">
                        {showInDropdown ? (
                          <div className="inline-flex items-center justify-center rounded-full bg-sky-100 px-2 py-2 dark:bg-sky-900/60">
                            <Check
                              className="h-4 w-4 text-sky-700 dark:text-sky-200"
                              aria-label="Visible in dropdown"
                            />
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500 dark:text-slate-400">Hidden</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totalScenarioPages > 1 ? (
            <div className="flex items-center justify-between rounded-lg border border-slate-200/70 bg-slate-50/70 px-3 py-2 text-xs text-slate-600 dark:border-slate-700/60 dark:bg-slate-800/60 dark:text-slate-300">
              <span>
                Page {scenarioPage + 1} of {totalScenarioPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="rounded-md border border-slate-200 px-2 py-1 font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/50"
                  disabled={scenarioPage === 0}
                  onClick={() => setScenarioPage(p => Math.max(0, p - 1))}
                >
                  Prev
                </button>
                <button
                  type="button"
                  className="rounded-md border border-slate-200 px-2 py-1 font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/50"
                  disabled={scenarioPage >= totalScenarioPages - 1}
                  onClick={() => setScenarioPage(p => Math.min(totalScenarioPages - 1, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      {renderScenariosCard()}

      {!isPublicChatPublished ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Publish this agent to enable shareable scenario links. Launch still works locally.
        </p>
      ) : null}
    </div>
  );
}
