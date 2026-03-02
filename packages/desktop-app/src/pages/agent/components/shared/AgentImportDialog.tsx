import { useTypedTranslation } from '@/i18n';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentPreviewTabs } from '@aglit-ai/shared-ui';
import type {
  AgentAsset,
  AgentSecurityConfig,
  ProviderModelSettings,
  PublishableProfileSummary,
} from '@aglit-ai/types';
import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';
import { Dialog, Transition } from '@headlessui/react';
import { AlertTriangle, ArrowLeft, Bot, Clock, Download, Loader2, X } from 'lucide-react';

import type { AgentToolContext } from '../../../../stores/agentStore';
import type { ApiAgent } from '../../../../types/api';

// Get the agent store URL from environment (e.g., https://store.aglit.ai or http://localhost:8788)
const AGENT_STORE_URL = import.meta.env.VITE_AGENT_STORE_URL || 'https://store.aglit.ai';

/**
 * Build a regex pattern to match the configured agent store URL.
 * Handles both production (https://store.aglit.ai) and dev (http://localhost:port) URLs.
 */
function buildStoreUrlPattern(): RegExp {
  try {
    const url = new URL(AGENT_STORE_URL);
    const host = url.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Escape regex special chars
    const protocol = url.protocol === 'https:' ? 'https' : 'https?'; // Allow http for localhost
    return new RegExp(`^${protocol}:\\/\\/${host}\\/agents\\/([^/]+)\\/?$`, 'i');
  } catch {
    // Fallback to production pattern if URL parsing fails
    return /^https:\/\/store\.aglit\.ai\/agents\/([^/]+)\/?$/i;
  }
}

const STORE_URL_PATTERN = buildStoreUrlPattern();

/**
 * Normalize an import URL to the correct API format.
 * Uses the configured VITE_AGENT_STORE_URL from environment.
 */
function normalizeImportUrl(url: string): string {
  const trimmed = url.trim();
  const match = trimmed.match(STORE_URL_PATTERN);
  if (match) {
    const [, agentId] = match;
    return `${AGENT_STORE_URL}/agents/${agentId}`;
  }
  return trimmed;
}

/**
 * Check if a URL is a valid Aglit agent import URL.
 * Validates against the configured VITE_AGENT_STORE_URL.
 */
function isValidImportUrl(url: string): boolean {
  return STORE_URL_PATTERN.test(url.trim());
}

type ImportStep = 'input' | 'preview' | 'importing' | 'success' | 'error';

/** Profile data extracted from agent archive for preview display */
interface ProfilesMap {
  browserProfiles: Record<string, any>;
  terminalProfiles: Record<string, any>;
  desktopAppProfiles: Record<string, any>;
}

/** Result of fetching agent preview */
interface PreviewResult {
  agents: ApiAgent[];
  profiles: ProfilesMap;
}

interface AgentImportDialogProps {
  /** Whether the dialog is open */
  isOpen: boolean;
  /** Callback when the dialog should close */
  onClose: () => void;
  /** Callback to fetch agent preview from URL - returns agents and profiles */
  onFetchPreview: (url: string) => Promise<PreviewResult>;
  /** Callback to import the agent */
  onImport: (url: string) => Promise<ApiAgent[]>;
  /** Callback when import is successful */
  onImportSuccess?: (agents: ApiAgent[]) => void;
  /** Initial URL to pre-fill (e.g., from deep link) */
  initialUrl?: string;
}

/**
 * Convert raw profile data from ProfilesMap to PublishableProfileSummary format.
 * This bridges the internal profile format to the shared-ui component format.
 */
function toProfileSummary(
  profile: any,
  type: 'browser' | 'terminal' | 'desktop',
  unknownProfileLabel: string
): PublishableProfileSummary | null {
  if (!profile) return null;

  const securitySettings = profile.settings?.securitySettings;

  return {
    name: profile.name || unknownProfileLabel,
    description: profile.description,
    // Browser-specific
    allowedOrigins: type === 'browser' ? securitySettings?.allowedOrigins : undefined,
    // Terminal-specific
    allowedCommands: type === 'terminal' ? securitySettings?.allowedCommands : undefined,
    allowedReadDirectories:
      type === 'terminal' ? securitySettings?.allowedReadDirectories : undefined,
    allowedWriteDirectories:
      type === 'terminal' ? securitySettings?.allowedWriteDirectories : undefined,
    // Desktop-specific (uses allowedAppIds directly or from settings)
    allowedAppIds:
      type === 'desktop' ? profile.allowedAppIds || securitySettings?.allowedAppIds : undefined,
  };
}

interface SecuritySummary {
  mode: 'real-machine' | 'unknown';
  hasBrowserProfile: boolean;
  hasTerminalProfile: boolean;
  toolCount: number;
  isReadOnlyCount: number;
  desktopProfileLabel: string;
  desktopProfileIsDefault: boolean;
}

function getSecuritySummary(agent: ApiAgent): SecuritySummary {
  const securityConfig = agent.securityConfig as AgentSecurityConfig | undefined;
  const toolContexts = (agent.toolIdToAgentSpecificToolContext || {}) as Record<
    string,
    Partial<AgentToolContext> | undefined
  >;
  let isReadOnlyCount = 0;
  for (const context of Object.values(toolContexts)) {
    if (
      context?.isReadOnly === true ||
      (Array.isArray(context?.isReadOnly) && context.isReadOnly.length > 0)
    ) {
      isReadOnlyCount++;
    }
  }
  return {
    mode: securityConfig?.mode || 'unknown',
    hasBrowserProfile: !!securityConfig?.browserProfileId,
    hasTerminalProfile: !!securityConfig?.terminalProfileId,
    toolCount: agent.toolIds?.length || 0,
    isReadOnlyCount,
    desktopProfileLabel:
      (securityConfig?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
        ? 'All apps & desktop'
        : 'Custom profile',
    desktopProfileIsDefault:
      (securityConfig?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  };
}

/** Agent preview wrapper for the import dialog */
function AgentImportPreview({
  agent,
  profiles,
  sourceUrl,
}: {
  agent: ApiAgent;
  profiles: ProfilesMap;
  sourceUrl?: string;
}) {
  const { t } = useTypedTranslation();
  const security = useMemo(() => getSecuritySummary(agent), [agent]);

  // Get the actual profile data for display and convert to PublishableProfileSummary
  const securityConfig = agent.securityConfig as AgentSecurityConfig | undefined;
  const browserProfileId = securityConfig?.browserProfileId;
  const terminalProfileId = securityConfig?.terminalProfileId;
  const desktopAppProfileId = securityConfig?.desktopAppProfileId;

  const browserProfile = toProfileSummary(
    browserProfileId ? profiles.browserProfiles[browserProfileId] : null,
    'browser',
    t('agents.import.unknownProfile')
  );
  const terminalProfile = toProfileSummary(
    terminalProfileId ? profiles.terminalProfiles[terminalProfileId] : null,
    'terminal',
    t('agents.import.unknownProfile')
  );
  const desktopAppProfile = toProfileSummary(
    desktopAppProfileId ? profiles.desktopAppProfiles[desktopAppProfileId] : null,
    'desktop',
    t('agents.import.unknownProfile')
  );

  // Normalize example phrases to array of { phrase: string }
  const examplePhrases = (agent.examplePhrases ?? [])
    .map(phrase => (typeof phrase === 'string' ? { phrase } : phrase))
    .filter((phrase): phrase is { phrase: string; tags?: string[] } =>
      Boolean(phrase && typeof phrase.phrase === 'string' && phrase.phrase.trim().length > 0)
    );

  // Extract auto-execute tool IDs from the agent's tool context
  const isReadOnlyToolIds = useMemo(() => {
    const toolContexts = (agent.toolIdToAgentSpecificToolContext || {}) as Record<
      string,
      Partial<AgentToolContext> | undefined
    >;
    return Object.entries(toolContexts)
      .filter(
        ([, context]) =>
          context?.isReadOnly === true ||
          (Array.isArray(context?.isReadOnly) && context.isReadOnly.length > 0)
      )
      .map(([toolId]) => toolId);
  }, [agent.toolIdToAgentSpecificToolContext]);

  // Cast provider settings for type safety
  const providerSettings = agent.providerSettings as ProviderModelSettings | undefined;
  const assets = agent.assets as AgentAsset[] | undefined;

  return (
    <div className="space-y-4">
      {/* Shared Agent Preview Tabs */}
      <AgentPreviewTabs
        systemPrompt={agent.systemPrompt}
        examplePhrases={examplePhrases}
        provider={providerSettings?.chatProvider}
        model={providerSettings?.chatModel}
        visionProvider={providerSettings?.visionProvider}
        visionModel={providerSettings?.visionModel}
        categories={agent.categories}
        assets={assets}
        toolIds={agent.toolIds}
        isReadOnlyToolIds={isReadOnlyToolIds}
        browserProfile={browserProfile}
        terminalProfile={terminalProfile}
        desktopAppProfile={desktopAppProfile}
        sourceUrl={sourceUrl}
        defaultTab="overview"
        toolsPerPage={6}
      />

      {/* Auto-execute Warning */}
      {security.isReadOnlyCount > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/60 dark:bg-amber-900/30">
          <Clock className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="text-xs text-amber-700 dark:text-amber-200">
            {t('agents.import.autoExecuteWarning', { count: security.isReadOnlyCount })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * AgentImportDialog provides a multi-step flow for importing agents:
 * 1. User enters the import URL
 * 2. System fetches and displays agent preview with security warnings
 * 3. User confirms import after reviewing the agent configuration
 * 4. Agent is imported and user is notified of success
 */
export function AgentImportDialog({
  isOpen,
  onClose,
  onFetchPreview,
  onImport,
  onImportSuccess,
  initialUrl,
}: AgentImportDialogProps) {
  const { t } = useTypedTranslation();
  const [step, setStep] = useState<ImportStep>('input');
  const [importUrl, setImportUrl] = useState('');
  const [previewAgents, setPreviewAgents] = useState<ApiAgent[]>([]);
  const [previewProfiles, setPreviewProfiles] = useState<ProfilesMap>({
    browserProfiles: {},
    terminalProfiles: {},
    desktopAppProfiles: {},
  });
  const [importedAgents, setImportedAgents] = useState<ApiAgent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);

  // Track if we've already attempted auto-fetch for this URL
  const lastAutoFetchedUrl = useRef<string>('');

  // Populate importUrl from initialUrl when dialog opens with a pre-filled URL
  useEffect(() => {
    if (isOpen && initialUrl && initialUrl.trim()) {
      setImportUrl(initialUrl.trim());
    }
  }, [isOpen, initialUrl]);

  const resetState = useCallback(() => {
    setStep('input');
    setImportUrl('');
    setPreviewAgents([]);
    setPreviewProfiles({
      browserProfiles: {},
      terminalProfiles: {},
      desktopAppProfiles: {},
    });
    setImportedAgents([]);
    setError(null);
    setLoading(false);
    setRiskAcknowledged(false);
    lastAutoFetchedUrl.current = '';
  }, []);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [onClose, resetState]);

  const handleBack = useCallback(() => {
    setStep('input');
    setPreviewAgents([]);
    setError(null);
    setRiskAcknowledged(false);
  }, []);

  const handleFetchPreview = useCallback(
    async (urlToFetch?: string) => {
      const url = urlToFetch || importUrl;
      if (!url.trim()) {
        setError(t('agents.import.enterUrl'));
        return;
      }

      // Normalize the URL to ensure correct API format
      const normalizedUrl = normalizeImportUrl(url);

      setLoading(true);
      setError(null);

      try {
        const { agents, profiles } = await onFetchPreview(normalizedUrl);
        if (!agents || agents.length === 0) {
          throw new Error(t('agents.import.noAgentsFound'));
        }
        setPreviewAgents(agents);
        setPreviewProfiles(profiles);
        setStep('preview');
        // Update the URL to the normalized version
        setImportUrl(normalizedUrl);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('agents.import.previewFailed'));
        // Stay on input step if auto-fetch fails
      } finally {
        setLoading(false);
      }
    },
    [importUrl, onFetchPreview, t]
  );

  // Auto-fetch preview when a valid import URL is pasted
  useEffect(() => {
    const trimmedUrl = importUrl.trim();
    if (
      step === 'input' &&
      !loading &&
      isValidImportUrl(trimmedUrl) &&
      trimmedUrl !== lastAutoFetchedUrl.current
    ) {
      lastAutoFetchedUrl.current = trimmedUrl;
      handleFetchPreview(trimmedUrl);
    }
  }, [importUrl, step, loading, handleFetchPreview]);

  const handleConfirmImport = useCallback(async () => {
    if (!riskAcknowledged) {
      setError(t('agents.import.acknowledgeSecurityWarning'));
      return;
    }

    setStep('importing');
    setError(null);

    try {
      // Use normalized URL for import
      const normalizedUrl = normalizeImportUrl(importUrl);
      const agents = await onImport(normalizedUrl);
      setImportedAgents(agents);
      setStep('success');
      onImportSuccess?.(agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agents.import.failed'));
      setStep('error');
    }
  }, [importUrl, onImport, onImportSuccess, riskAcknowledged, t]);

  const handleRetry = useCallback(() => {
    setError(null);
    setStep('input');
    setRiskAcknowledged(false);
  }, []);

  return (
    <Transition appear show={isOpen} as={Fragment}>
      <Dialog as="div" className="relative z-50" onClose={handleClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-200"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm" />
        </Transition.Child>

        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-200"
              enterFrom="opacity-0 scale-95"
              enterTo="opacity-100 scale-100"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 scale-100"
              leaveTo="opacity-0 scale-95"
            >
              <Dialog.Panel className="w-full max-w-2xl transform rounded-2xl bg-white shadow-2xl transition-all dark:bg-slate-900">
                {/* Header */}
                <div className="flex items-center justify-between border-b border-sky-200 px-6 py-4 dark:border-slate-700">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {step === 'preview' && (
                      <button
                        onClick={handleBack}
                        className="rounded-lg p-1.5 text-slate-500 transition hover:bg-sky-100 hover:text-sky-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300 flex-shrink-0"
                        title={t('agents.import.backToUrlInput')}
                      >
                        <ArrowLeft className="h-5 w-5" />
                      </button>
                    )}
                    {/* Show icon + title + description in header during preview */}
                    {step === 'preview' && previewAgents.length > 0 ? (
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-blue-600">
                          {previewAgents[0]?.picture ? (
                            <img
                              src={previewAgents[0].picture}
                              alt=""
                              className="h-full w-full rounded-lg object-cover"
                            />
                          ) : (
                            <Bot className="h-4 w-4 text-white" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <Dialog.Title className="text-base font-semibold text-slate-900 dark:text-white truncate">
                            {previewAgents[0]?.name || t('agents.import.unnamedAgent')}
                          </Dialog.Title>
                          {previewAgents[0]?.shortDescription && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {previewAgents[0].shortDescription}
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <Dialog.Title className="text-lg font-semibold text-slate-900 dark:text-white">
                        {step === 'input' && t('agents.import.title')}
                        {step === 'importing' && t('agents.import.importing')}
                        {step === 'success' && t('agents.import.success')}
                        {step === 'error' && t('agents.import.failed')}
                      </Dialog.Title>
                    )}
                  </div>
                  <button
                    onClick={handleClose}
                    className="rounded-lg p-2 text-slate-500 transition hover:bg-sky-100 hover:text-sky-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Content */}
                <div className="max-h-[70vh] overflow-y-auto px-6 py-4">
                  {/* Step 1: URL Input */}
                  {step === 'input' && (
                    <div className="space-y-4">
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        {t('agents.import.dialogIntro')}
                      </p>

                      <div>
                        <label
                          htmlFor="import-url"
                          className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                        >
                          {t('agents.import.urlLabel')}
                        </label>
                        <input
                          id="import-url"
                          type="url"
                          value={importUrl}
                          onChange={e => {
                            setImportUrl(e.target.value);
                            setError(null);
                          }}
                          placeholder={`${AGENT_STORE_URL}/agents/...`}
                          className="mt-1 w-full rounded-lg border border-sky-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder-slate-400 transition focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:border-sky-400"
                          onKeyDown={e => {
                            if (e.key === 'Enter' && !loading) {
                              handleFetchPreview();
                            }
                          }}
                        />
                      </div>

                      {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                          {error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 2: Preview */}
                  {step === 'preview' && previewAgents.length > 0 && (
                    <div className="space-y-4">
                      {/* Agent Preview for each agent */}
                      {previewAgents.map((agent, index) => (
                        <AgentImportPreview
                          key={agent.id || index}
                          agent={agent}
                          profiles={previewProfiles}
                          sourceUrl={importUrl}
                        />
                      ))}

                      {/* Error display in preview */}
                      {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                          {error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 3: Importing */}
                  {step === 'importing' && (
                    <div className="flex flex-col items-center justify-center py-12">
                      <Loader2 className="h-10 w-10 animate-spin text-sky-500" />
                      <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
                        {t('agents.import.importingResources')}
                      </p>
                    </div>
                  )}

                  {/* Step 4: Success */}
                  {step === 'success' && (
                    <div className="space-y-4">
                      <div className="flex flex-col items-center justify-center py-8">
                        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-sky-900/30">
                          <Download className="h-8 w-8 text-sky-600 dark:text-sky-400" />
                        </div>
                        <h3 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
                          {t('agents.import.success')}
                        </h3>
                        <p className="mt-2 text-center text-sm text-slate-600 dark:text-slate-300">
                          {importedAgents.length === 1
                            ? t('agents.import.addedToAgents', {
                                name: importedAgents[0]?.name || t('agents.import.unnamedAgent'),
                              })
                            : t('agents.import.addedToLibrary', { count: importedAgents.length })}
                        </p>
                      </div>

                      {importedAgents.length > 0 && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                          <h4 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                            {t('agents.import.importedAgentsLabel')}
                          </h4>
                          <ul className="mt-2 space-y-1">
                            {importedAgents.map((agent, index) => (
                              <li
                                key={agent.id || index}
                                className="text-sm text-slate-600 dark:text-slate-300"
                              >
                                {agent.name || t('agents.import.unnamedAgent')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 5: Error */}
                  {step === 'error' && (
                    <div className="flex flex-col items-center justify-center py-8">
                      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
                        <AlertTriangle className="h-8 w-8 text-red-600 dark:text-red-400" />
                      </div>
                      <h3 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
                        {t('agents.import.failed')}
                      </h3>
                      <p className="mt-2 text-center text-sm text-red-600 dark:text-red-400">
                        {error || t('agents.import.unexpectedError')}
                      </p>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="border-t border-sky-200 px-6 py-4 dark:border-slate-700">
                  {step === 'input' && (
                    <div className="flex items-center justify-between gap-3">
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        {t('common.action.cancel')}
                      </button>
                      <button
                        onClick={() => handleFetchPreview()}
                        disabled={loading || !importUrl.trim()}
                        className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        {loading ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            {t('common.status.loading')}
                          </>
                        ) : (
                          <>
                            <Download className="h-4 w-4" />
                            {t('agents.import.previewAction')}
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {step === 'preview' && (
                    <div className="space-y-4">
                      {/* Security acknowledgment checkbox - above buttons */}
                      <label className="flex items-start gap-2.5 cursor-pointer rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/30">
                        <input
                          type="checkbox"
                          checked={riskAcknowledged}
                          onChange={e => setRiskAcknowledged(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-amber-300 text-amber-600 focus:ring-amber-500 dark:border-amber-700"
                        />
                        <span className="text-xs text-amber-800 dark:text-amber-200">
                          {t('agents.import.securityAcknowledgement')}
                        </span>
                      </label>

                      {/* Buttons row */}
                      <div className="flex items-center justify-end gap-3">
                        <button
                          onClick={handleBack}
                          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                          {t('common.action.back')}
                        </button>
                        <button
                          onClick={handleConfirmImport}
                          disabled={!riskAcknowledged}
                          className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500"
                          title={
                            !riskAcknowledged
                              ? t('agents.import.acknowledgeSecurityWarning')
                              : undefined
                          }
                        >
                          <Download className="h-4 w-4" />
                          {t('agents.import.confirmAction')}
                        </button>
                      </div>
                    </div>
                  )}

                  {step === 'success' && (
                    <div className="flex justify-end">
                      <button
                        onClick={handleClose}
                        className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        {t('common.action.done')}
                      </button>
                    </div>
                  )}

                  {step === 'error' && (
                    <div className="flex items-center justify-end gap-3">
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        {t('common.action.close')}
                      </button>
                      <button
                        onClick={handleRetry}
                        className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        {t('common.action.tryAgain')}
                      </button>
                    </div>
                  )}
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition>
  );
}
