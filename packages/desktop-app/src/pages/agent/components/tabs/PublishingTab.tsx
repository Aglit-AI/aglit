import type { ChatDialogMode } from '@/components/chat/dialog/types';

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import type { AgentScenario } from '@aglit-ai/types';
import { Check, Copy, ExternalLink, Plus, Sparkles, Trash2, Upload } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import { useToast } from '../../../../hooks/useToast';
import { executeTool } from '../../../../hooks/useToolsAPI';
import type { ApiAgent } from '../../../../types/api';
import { encodeScenarioContext } from '../../../../utils/scenarios';
import { ApiKeyGenerator } from '../shared/ApiKeyGenerator';
import { RemoteChatLinkCard } from '../shared/RemoteChatLinkCard';
import { ConnectorsTab } from './ConnectorsTab';

interface PublishAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'primary-light' | 'secondary';
  icon?: ReactNode;
}

interface PublishOptionContent {
  title: string;
  description: string;
  actions: PublishAction[];
  helperText?: string;
  content?: ReactNode;
}

interface PublishingTabProps {
  onOpenPublishDialog: () => void;
  onPublishLocalAgent: () => void;
  onUnpublishLocalAgent: () => void;
  localPublishLoading: boolean;
  localUnpublishLoading: boolean;
  canPublishLocal: boolean;
  isPublicChatPublished?: boolean;
  publicChatUrl?: string;
  onCopyPublicChatUrl: () => void;
  onOpenPublicChatUrl: () => void;
  copiedPublicChatUrl: boolean;
  agentId?: string | null;
  // Local publish state with URLs and public agent ID
  localPublishState?: { shareUrl?: string; pageUrl?: string; publicAgentId?: string } | null;
  // Connectors props
  agent?: ApiAgent | null;
  onLaunchAgent?: (
    agentId: string,
    message?: string,
    mode?: ChatDialogMode,
    windowed?: boolean
  ) => void;
  onLaunchScenario?: (agentId: string, scenario: AgentScenario, context?: string | null) => void;
  disableScenarioLaunch?: boolean;
}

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

export function PublishingTab({
  onOpenPublishDialog,
  onPublishLocalAgent,
  onUnpublishLocalAgent,
  localPublishLoading,
  localUnpublishLoading,
  canPublishLocal,
  isPublicChatPublished = false,
  publicChatUrl = '',
  onCopyPublicChatUrl,
  onOpenPublicChatUrl,
  copiedPublicChatUrl,
  agentId,
  localPublishState,
  agent,
  onLaunchAgent,
  onLaunchScenario,
  disableScenarioLaunch = false,
}: PublishingTabProps) {
  const toast = useToast();
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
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
  const [copiedScenarioId, setCopiedScenarioId] = useState<string | null>(null);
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
      scenarioContextDefaults[scenario.id] ??
      [{ id: createEntryId(), key: '', value: '' }],
    [scenarioContextDefaults, scenarioContexts]
  );

  const isLocalPublished = Boolean(localPublishState?.shareUrl);
  const localShareUrl = localPublishState?.shareUrl || '';

  const handleCopyShareUrl = () => {
    if (localShareUrl) {
      navigator.clipboard.writeText(localShareUrl);
      setCopiedShareUrl(true);
      setTimeout(() => setCopiedShareUrl(false), 2000);
    }
  };

  const handleOpenShareUrl = () => {
    if (localShareUrl) {
      window.open(localShareUrl, '_blank');
    }
  };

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
      x_aglit_tool_reason: `UI: Open scenario ${scenario.name}`,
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
      [scenarioId]: [...(prev[scenarioId] ?? scenarioContextDefaults[scenarioId] ?? []), { id: createEntryId(), key: '', value: '' }],
    }));
  };

  const handleRemoveScenarioContextRow = (scenarioId: string, entryId: string) => {
    setScenarioContexts(prev => {
      const nextEntries = (prev[scenarioId] ?? scenarioContextDefaults[scenarioId] ?? []).filter(
        entry => entry.id !== entryId
      );
      return {
        ...prev,
        [scenarioId]: nextEntries.length > 0 ? nextEntries : [{ id: createEntryId(), key: '', value: '' }],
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
    } catch (error) {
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

  const handleCopyScenarioLink = async (scenario: AgentScenario) => {
    const url = await buildScenarioUrl(scenario);
    if (!url) return;

    try {
      await navigator.clipboard.writeText(url);
      setCopiedScenarioId(scenario.id);
      setTimeout(() => setCopiedScenarioId(null), 2000);
      toast.success('Scenario link copied');
    } catch (error) {
      toast.error('Failed to copy link to clipboard.');
    }
  };
  const publicChatOption: PublishOptionContent = {
    title: 'Public Chat',
    description:
      isPublicChatPublished && publicChatUrl
        ? `Your agent is published at: ${publicChatUrl}`
        : 'Publish chats online for anyone to use while your computer is online and the Aglit AI desktop app is running.',
    actions:
      isPublicChatPublished && publicChatUrl
        ? [
            {
              label: 'Open public chat',
              onClick: onOpenPublicChatUrl,
              icon: <ExternalLink className="h-4 w-4" />,
              variant: 'primary',
            },
            {
              label: 'Configure',
              onClick: onOpenPublishDialog,
              icon: <Sparkles className="h-4 w-4" />,
              variant: 'secondary',
            },
          ]
        : [
            {
              label: 'Publish',
              onClick: onOpenPublishDialog,
              icon: <Sparkles className="h-4 w-4" />,
              variant: 'primary',
            },
          ],
    content:
      isPublicChatPublished && publicChatUrl ? (
        <RemoteChatLinkCard
          url={publicChatUrl}
          isReady={isPublicChatPublished}
          copied={copiedPublicChatUrl}
          onCopy={onCopyPublicChatUrl}
          onOpen={onOpenPublicChatUrl}
          showOpenButton={false}
          extraActions={
            agentId ? (
              <ApiKeyGenerator
                agentId={agentId}
                variant="compact"
                showFullForm={false}
                defaultKeyName={`Remote Chat Key - ${new Date().toLocaleString()}`}
              />
            ) : null
          }
        />
      ) : null,
  };

  const sharableAgentOption: PublishOptionContent = {
    title: 'Sharable Agent',
    description: isLocalPublished
      ? 'Your agent is published and can be imported by other users.'
      : 'Publish an agent (and its related resources) as a downloadable zip so other users can import it locally.',
    actions: isLocalPublished
      ? [
          {
            label: localUnpublishLoading ? 'Unpublishing…' : 'Unpublish',
            onClick: onUnpublishLocalAgent,
            disabled: localUnpublishLoading,
            icon: <Trash2 className="h-4 w-4" />,
            variant: 'secondary',
          },
        ]
      : [
          {
            label: localPublishLoading ? 'Publishing…' : 'Publish',
            onClick: onPublishLocalAgent,
            disabled: !canPublishLocal || localPublishLoading,
            icon: <Upload className="h-4 w-4" />,
          },
        ],
    content: isLocalPublished ? (
      <div className="mt-3 rounded-lg border border-slate-200/60 bg-slate-50/50 p-3 dark:border-slate-700/60 dark:bg-slate-800/50 space-y-2">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Share URL</p>
        <div
          className="break-all text-xs font-mono text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/60 rounded px-2 py-1.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
          onClick={handleCopyShareUrl}
          title={`Click to copy: ${localShareUrl}`}
        >
          {localShareUrl}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleCopyShareUrl}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 hover:bg-slate-200 dark:hover:bg-slate-700/70 transition-colors"
            title="Copy URL"
          >
            {copiedShareUrl ? (
              <Check className="h-2.5 w-2.5 text-green-500" />
            ) : (
              <Copy className="h-2.5 w-2.5" />
            )}
            {copiedShareUrl ? 'Copied!' : 'Copy URL'}
          </button>
          <button
            onClick={handleOpenShareUrl}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 hover:bg-slate-200 dark:hover:bg-slate-700/70 transition-colors"
            title="Open in browser"
          >
            <ExternalLink className="h-2.5 w-2.5" />
            Open
          </button>
        </div>
      </div>
    ) : null,
    helperText: isLocalPublished
      ? undefined
      : canPublishLocal
        ? 'Share the generated download URL with collaborators who want to import the agent.'
        : 'Select an editable agent to enable publishing.',
  };

  const renderOptionCard = (option: PublishOptionContent) => (
    <div className="flex h-full flex-col rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
      <div className="flex-1">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">{option.title}</h3>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{option.description}</p>
        {option.content ? <div className="mt-4">{option.content}</div> : null}
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {option.helperText ? (
          <span className="text-xs text-slate-500 dark:text-slate-400">{option.helperText}</span>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          {option.actions.map(action => (
            <GradientButton
              key={action.label}
              variant={action.variant ?? 'primary'}
              onClick={action.disabled ? undefined : action.onClick}
              disabled={action.disabled}
            >
              {action.icon}
              <span>{action.label}</span>
            </GradientButton>
          ))}
        </div>
      </div>
    </div>
  );

  const renderScenariosCard = () => (
    <div className="rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">Scenarios</h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Share scripted demos powered by the SDK and your existing custom tools.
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
                  <th className="px-3 py-2 text-left w-1/2">Scenario</th>
                  <th className="px-3 py-2 text-left w-2/5">Context</th>
                  <th className="px-3 py-2 text-left w-[120px]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {paginatedScenarios.map(scenario => {
                  const contextEntries = getScenarioEntries(scenario);
                  const variables =
                    scenario.variables && Object.keys(scenario.variables).length > 0
                      ? Object.entries(scenario.variables)
                      : [];

                  return (
                    <tr key={scenario.id} className="align-top">
                      <td className="px-3 py-3">
                        <div className="flex flex-col gap-1">
                          <span className="text-base font-semibold text-slate-900 dark:text-white">
                            {scenario.name}
                          </span>
                          <span className="text-sm text-slate-600 dark:text-slate-300">
                            {scenario.description ||
                              'Runs a scripted tool sequence for this agent.'}
                          </span>
                          {variables.length > 0 ? (
                            <div className="flex flex-wrap gap-1 pt-1">
                              {variables.map(([key, value]) => (
                                <span
                                  key={key}
                                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  <span className="text-slate-500 dark:text-slate-400">
                                    {key}:
                                  </span>
                                  <span className="text-slate-700 dark:text-slate-100">
                                    {String(value)}
                                  </span>
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-3 py-3 w-[420px]">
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
                                  onClick={() => handleRemoveScenarioContextRow(scenario.id, entry.id)}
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
                      <td className="px-3 py-3 w-[140px]">
                        <div className="flex flex-col items-stretch gap-2">
                          <GradientButton
                            variant="primary"
                            size="sm"
                            disabled={!publicChatUrl}
                            onClick={() => void handleCopyScenarioLink(scenario)}
                            title={
                              publicChatUrl
                                ? 'Copy a shareable URL with context'
                                : 'Publish chat to copy a link'
                            }
                            >
                              {copiedScenarioId === scenario.id ? (
                                <Check className="h-4 w-4" />
                              ) : (
                                <Copy className="h-4 w-4" />
                              )}
                              <span>{copiedScenarioId === scenario.id ? 'Copied' : 'Copy link'}</span>
                            </GradientButton>
                          <GradientButton
                            variant="primary-light"
                            size="sm"
                            onClick={() => void handleLaunchScenario(scenario)}
                            title="Run this scripted demo now"
                            disabled={disableScenarioLaunch || !scenario.toolId}
                          >
                            Launch
                          </GradientButton>
                          {scenario.toolId ? (
                            <GradientButton
                                variant="secondary"
                                size="sm"
                                onClick={() => void handleOpenScenarioDirectory(scenario)}
                              >
                                Open files
                              </GradientButton>
                            ) : null}
                        </div>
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
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {renderOptionCard(publicChatOption)}
        {renderOptionCard(sharableAgentOption)}
      </div>

      {agent && onLaunchAgent && <ConnectorsTab item={agent} onLaunchAgent={onLaunchAgent} />}

      {renderScenariosCard()}
    </div>
  );
}
