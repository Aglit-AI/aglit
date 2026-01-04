import type { ChatDialogMode } from '@/components/chat/dialog/types';

import { ReactNode, useEffect, useMemo, useState } from 'react';

import type { AgentScenario } from '@aglit-ai/types';
import { Check, Copy, ExternalLink, Sparkles, Trash2, Upload } from 'lucide-react';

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
}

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
}: PublishingTabProps) {
  const toast = useToast();
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const scenarios = Array.isArray(agent?.scenarios) ? (agent?.scenarios as AgentScenario[]) : [];
  const scenarioContextDefaults = useMemo(() => {
    const mapping: Record<string, string> = {};
    scenarios.forEach(scenario => {
      mapping[scenario.id] = buildScenarioContextTemplate(scenario);
    });
    return mapping;
  }, [scenarios]);
  const [scenarioContexts, setScenarioContexts] = useState<Record<string, string>>(
    () => scenarioContextDefaults
  );
  const [copiedScenarioId, setCopiedScenarioId] = useState<string | null>(null);
  const [scenarioPage, setScenarioPage] = useState(0);
  const pageSize = 4;
  const totalScenarioPages = Math.max(1, Math.ceil(scenarios.length / pageSize));
  const paginatedScenarios = scenarios.slice(
    scenarioPage * pageSize,
    scenarioPage * pageSize + pageSize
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
          next[scenario.id] = buildScenarioContextTemplate(scenario);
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
  const handleScenarioContextChange = (scenarioId: string, value: string) => {
    setScenarioContexts(prev => ({
      ...prev,
      [scenarioId]: value,
    }));
  };

  const handleResetScenarioContext = (scenario: AgentScenario) => {
    setScenarioContexts(prev => ({
      ...prev,
      [scenario.id]: buildScenarioContextTemplate(scenario),
    }));
  };

  const buildScenarioUrl = async (scenario: AgentScenario): Promise<string | null> => {
    if (!publicChatUrl) {
      toast.error('Publish this agent to share or launch a scenario.');
      return null;
    }
    const rawContext = scenarioContexts[scenario.id] ?? scenarioContextDefaults[scenario.id] ?? '';
    let parsedContext: any = {};
    if (rawContext.trim().length > 0) {
      try {
        parsedContext = JSON.parse(rawContext);
      } catch (error) {
        toast.error('Context must be valid JSON before copying the link.');
        return null;
      }
    }
    const encodedContext = encodeScenarioContext(parsedContext);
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
    if (onLaunchAgent && agentId) {
      // Launch inside the desktop app (windowed chat) instead of opening the public link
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
        <div className="mt-4 space-y-3">
          {paginatedScenarios.map(scenario => (
            <div
              key={scenario.id}
              className="flex flex-col gap-3 rounded-xl border border-slate-200/60 bg-white/80 p-3 dark:border-slate-700/60 dark:bg-slate-900/60"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 pr-3">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    {scenario.name}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {scenario.description || 'Runs a scripted tool sequence for this agent.'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Entry:{' '}
                    <code className="rounded bg-slate-800/70 px-1.5 py-0.5 text-[11px] text-sky-200">
                      {scenario.entryPoint || 'main.ts'}
                    </code>
                    {scenario.toolId ? (
                      <span className="ml-1 text-[11px] text-slate-500 dark:text-slate-400">
                        • Tool: {scenario.toolId}
                      </span>
                    ) : null}
                  </p>
                  {scenario.variables && Object.keys(scenario.variables).length > 0 ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">
                        Variables:
                      </span>{' '}
                      {Object.entries(scenario.variables)
                        .map(([key, value]) => `${key}=${String(value)}`)
                        .join(', ')}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200/70 bg-slate-50/60 p-3 dark:border-slate-700/60 dark:bg-slate-800/60">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-300">
                    Context (base64-encoded into link)
                  </span>
                  <button
                    className="text-[11px] font-medium text-sky-600 hover:text-sky-500 dark:text-sky-300 dark:hover:text-sky-200"
                    onClick={() => handleResetScenarioContext(scenario)}
                    type="button"
                  >
                    Reset to default
                  </button>
                </div>
                <textarea
                  value={
                    scenarioContexts[scenario.id] ?? scenarioContextDefaults[scenario.id] ?? ''
                  }
                  onChange={event => handleScenarioContextChange(scenario.id, event.target.value)}
                  rows={4}
                  className="mt-2 w-full rounded-md border border-slate-200 bg-white/90 px-2 py-1.5 text-xs font-mono text-slate-800 shadow-sm outline-none transition focus:border-sky-400 focus:ring-1 focus:ring-sky-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-sky-400"
                  placeholder={`{\n  "name": "Leo",\n  "description": "Custom variables become env CONTEXT"\n}`}
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  We base64-encode this JSON into the link so the script can read{' '}
                  <code>env.CONTEXT</code>. Override name/description before copying.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GradientButton
                  variant="primary"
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
                  <span>{copiedScenarioId === scenario.id ? 'Copied' : 'Copy scenario link'}</span>
                </GradientButton>
                <GradientButton
                  variant="secondary"
                  onClick={() => handleResetScenarioContext(scenario)}
                >
                  Reset context
                </GradientButton>
                {scenario.toolId ? (
                  <>
                    <GradientButton
                      variant="primary-light"
                      onClick={() => void handleLaunchScenario(scenario)}
                      title="Run this scripted demo now"
                    >
                      Launch
                    </GradientButton>
                    <GradientButton
                      variant="secondary"
                      onClick={() => void handleOpenScenarioDirectory(scenario)}
                    >
                      Open files
                    </GradientButton>
                  </>
                ) : (
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    Add a toolId to open files
                  </span>
                )}
              </div>
            </div>
          ))}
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

      {renderScenariosCard()}

      {agent && onLaunchAgent && <ConnectorsTab item={agent} onLaunchAgent={onLaunchAgent} />}
    </div>
  );
}
