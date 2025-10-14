import { Fragment, useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Download } from 'lucide-react';

import { EnhancementSummaryCard } from '../EnhancementSummaryCard';
import { GradientButton } from '../GradientButton';

interface EnhancementSummary {
  title?: string;
  name: string;
  version?: number | null;
  description?: string | null;
  updatedAt?: string | null;
  recentVersion?: number | null;
  recentUpdateAt?: number | null;
}

interface SessionViewerHeaderProps {
  session: SessionConversation;
  providerLabel: string;
  modelLabel: string;
  onAgentClick: () => void;
  onOpenExportDialog: () => void;
  canExport: boolean;
  formatTimestamp: (date: Date) => string;
  hideActionButtons: boolean;
  showImproveAgentButton: boolean;
  isDefaultAgent: boolean;
  onRequestAgentImprovement?: (options: {
    additionalNotes: string;
    startDirectory: string | null;
  }) => Promise<void> | void;
  defaultImproveStartDirectory?: string | null;
  enhancementSummary?: EnhancementSummary | null;
  getProviderIcon: (provider: string) => JSX.Element | null;
  agentPicture?: string | null;
  agentVersionOverride?: number | null;
  agentToolNames?: string[];
  securityProfiles?: {
    browser?: { id: string; name?: string | null; isDefault?: boolean };
    container?: {
      id: string;
      name?: string | null;
      executionMode?: string | null;
      runtime?: string | null;
      isDefault?: boolean;
    };
  };
  onNavigateToSecurityProfile?: (type: 'browser' | 'container', profileId: string) => void;
  onPublishSession?: () => void;
  onEvaluateSession?: () => void;
  publishDisabled?: boolean;
  publishLoading?: boolean;
  evaluateDisabled?: boolean;
  evaluateLoading?: boolean;
  onCreateToolFromSession?: (session: SessionConversation) => void;
  createToolDisabled?: boolean;
  createToolLoading?: boolean;
  variant?: 'default' | 'compact';
}

export function SessionViewerHeader({
  session,
  providerLabel,
  modelLabel,
  onAgentClick,
  onOpenExportDialog,
  canExport,
  formatTimestamp,
  hideActionButtons,
  showImproveAgentButton,
  isDefaultAgent,
  onRequestAgentImprovement,
  defaultImproveStartDirectory,
  enhancementSummary,
  getProviderIcon: _getProviderIcon,
  agentPicture,
  agentVersionOverride,
  agentToolNames = [],
  securityProfiles,
  onNavigateToSecurityProfile: _onNavigateToSecurityProfile,
  onPublishSession,
  onEvaluateSession,
  publishDisabled = false,
  publishLoading = false,
  evaluateDisabled = false,
  evaluateLoading = false,
  onCreateToolFromSession,
  createToolDisabled = false,
  createToolLoading = false,
  variant = 'default',
}: SessionViewerHeaderProps) {
  const agentInitials = useMemo(() => {
    return (session.agentName || 'Agent')
      .split(' ')
      .map(part => part.charAt(0))
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }, [session.agentName]);

  const agentVersion =
    typeof agentVersionOverride === 'number'
      ? agentVersionOverride
      : typeof session.metadata?.agentVersion === 'number'
        ? session.metadata.agentVersion
        : null;

  void _getProviderIcon;
  void _onNavigateToSecurityProfile;

  const browserDisplay =
    securityProfiles?.browser?.name ||
    securityProfiles?.browser?.id ||
    'Default (No Sandbox)';

  const containerDisplay =
    securityProfiles?.container?.name ||
    securityProfiles?.container?.id ||
    'Default (No Sandbox)';

  const formatLabeledValue = (value: string | null | undefined, label: string): string | null => {
    if (!value) {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const lowered = trimmed.toLowerCase();
    const prefixed = `${label.toLowerCase()}:`;
    if (lowered.startsWith(prefixed)) {
      return trimmed;
    }
    return `${label}: ${trimmed}`;
  };

  const providerSection = formatLabeledValue(providerLabel, 'Provider');
  const modelSection = formatLabeledValue(modelLabel, 'Model');
  const browserSection = formatLabeledValue(browserDisplay, 'Browser');
  const containerSection = formatLabeledValue(containerDisplay, 'Container');
  const toolsSection =
    agentToolNames.length > 0
      ? ['Tools:', ...agentToolNames.map(name => `* ${name}`)].join('\n')
      : null;

  const tooltipSections = [
    browserSection,
    containerSection,
    providerSection,
    modelSection,
    toolsSection,
  ].filter((section): section is string => Boolean(section));

  const agentTooltip = tooltipSections.length > 0 ? tooltipSections.join('\n') : undefined;

  const agentButton = (
    <button
      type="button"
      onClick={onAgentClick}
      className="flex items-center gap-1.5 text-sky-300 hover:text-sky-200 hover:underline transition-colors"
      title={agentTooltip}
    >
      {agentPicture ? (
        <img
          src={agentPicture}
          alt={session.agentName}
          className="h-4 w-4 rounded-lg object-cover border border-blue-400/30"
          loading="lazy"
        />
      ) : (
        <div className="flex h-4 w-4 items-center justify-center rounded-lg bg-cyan-500/20 text-[10px] font-semibold text-cyan-200 border border-cyan-400/40">
          {agentInitials}
        </div>
      )}
      <span className="truncate max-w-[140px] sm:max-w-[200px] text-left">{session.agentName}</span>
    </button>
  );

  const metaRow =
    variant === 'compact'
      ? null
      : (
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-400">
            <div className="flex items-center gap-2">
              {agentButton}
              {agentVersion !== null ? (
                <span className="text-slate-300">v{agentVersion}</span>
              ) : null}
            </div>
            <span className="text-slate-600">•</span>
            <span>{formatTimestamp(session.startTime)}</span>
          </div>
        );

  const renderDownloadButton =
    !hideActionButtons && onOpenExportDialog
      ? (
          <button
            type="button"
            onClick={onOpenExportDialog}
            disabled={!canExport}
            className={`inline-flex items-center justify-center transition-colors ${
              canExport
                ? 'text-slate-300 hover:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40'
                : 'text-slate-600 opacity-60 cursor-not-allowed'
            }`}
            aria-label="Download session transcript"
          >
            <Download size={16} />
          </button>
        )
      : null;

  const renderActionButtons =
    !hideActionButtons &&
    (onPublishSession ||
      onEvaluateSession ||
      onCreateToolFromSession ||
      (showImproveAgentButton && !isDefaultAgent && onRequestAgentImprovement));

  const headerTitle =
    variant === 'compact'
      ? session.agentName || session.title || 'Session'
      : session.title || 'Session';

  return (
    <div
      className={`px-4 py-3 sm:px-6 sm:py-4 border-b border-slate-700 flex-shrink-0 ${
        variant === 'compact' ? 'bg-slate-900/70' : ''
      }`}
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2
              className={`${
                variant === 'compact'
                  ? 'text-base sm:text-lg font-semibold text-white'
                  : 'text-lg font-semibold text-white'
              } truncate`}
            >
              {headerTitle}
            </h2>
            {variant === 'compact' ? null : renderDownloadButton}
          </div>
          {variant !== 'compact' && renderActionButtons ? (
            <div className="flex items-center gap-2 ml-auto">
              {onPublishSession ? (
                <GradientButton
                  onClick={onPublishSession}
                  disabled={publishDisabled || publishLoading}
                  variant="primary"
                  size="md"
                  className="py-2.5 px-4"
                >
                  {publishLoading ? 'Opening…' : 'Publish'}
                </GradientButton>
              ) : null}
              {onCreateToolFromSession ? (
                <GradientButton
                  onClick={() => onCreateToolFromSession(session)}
                  disabled={createToolDisabled || createToolLoading}
                  variant="secondary"
                  size="md"
                  className="py-2.5 px-4"
                >
                  {createToolLoading ? 'Creating…' : 'Create Tool'}
                </GradientButton>
              ) : null}
              {onEvaluateSession ? (
                <GradientButton
                  onClick={onEvaluateSession}
                  disabled={evaluateDisabled || evaluateLoading}
                  variant="secondary"
                  size="md"
                  className="py-2.5 px-4"
                >
                  {evaluateLoading ? 'Evaluating…' : 'Evaluate'}
                </GradientButton>
              ) : showImproveAgentButton && !isDefaultAgent && onRequestAgentImprovement ? (
                <GradientButton
                  onClick={() => {
                    void Promise.resolve(
                      onRequestAgentImprovement({
                        additionalNotes: '',
                        startDirectory: defaultImproveStartDirectory || null,
                      })
                    ).catch(() => undefined);
                  }}
                  variant="secondary"
                  size="md"
                  className="py-2.5 px-4"
                >
                  Enhance
                </GradientButton>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-400">
          <div className="flex items-center gap-2">
            {agentButton}
            {agentVersion !== null ? (
              <span className="text-slate-300">v{agentVersion}</span>
            ) : null}
          </div>
          <span className="text-slate-600">•</span>
          <span>{formatTimestamp(session.startTime)}</span>
        </div>
      </div>
      {enhancementSummary ? (
        <div className="mt-3">
          <EnhancementSummaryCard
            title={enhancementSummary.title ?? 'Enhancing Agent'}
            name={enhancementSummary.name}
            version={enhancementSummary.version}
            description={enhancementSummary.description}
            updatedAt={enhancementSummary.updatedAt}
            recentVersion={enhancementSummary.recentVersion}
            recentUpdateAt={enhancementSummary.recentUpdateAt}
            className="w-full"
          />
        </div>
      ) : null}
    </div>
  );
}
