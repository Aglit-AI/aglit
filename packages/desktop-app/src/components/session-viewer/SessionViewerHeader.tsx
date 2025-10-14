import { Fragment, useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Download, Globe, Terminal as TerminalIcon } from 'lucide-react';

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
  securityProfiles?: {
    browser?: { id: string; name?: string | null };
    container?: {
      id: string;
      name?: string | null;
      executionMode?: string | null;
      runtime?: string | null;
    };
  };
  onNavigateToSecurityProfile?: (type: 'browser' | 'container', profileId: string) => void;
  onPublishSession?: () => void;
  onEvaluateSession?: () => void;
  publishDisabled?: boolean;
  publishLoading?: boolean;
  evaluateDisabled?: boolean;
  evaluateLoading?: boolean;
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
  getProviderIcon,
  agentPicture,
  agentVersionOverride,
  securityProfiles,
  onNavigateToSecurityProfile,
  onPublishSession,
  onEvaluateSession,
  publishDisabled = false,
  publishLoading = false,
  evaluateDisabled = false,
  evaluateLoading = false,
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

  const agentButton = (
    <button
      type="button"
      onClick={onAgentClick}
      className="flex items-center gap-1.5 text-sky-300 hover:text-sky-200 hover:underline transition-colors"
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

  const providerItem = (
    <div className="flex items-center gap-1.5 text-slate-300">
      {getProviderIcon(providerLabel)}
      <span className="capitalize whitespace-nowrap">{providerLabel}</span>
    </div>
  );

  const modelItem = (
    <span className="capitalize whitespace-nowrap text-slate-300">{modelLabel}</span>
  );

  const canNavigateToProfiles = typeof onNavigateToSecurityProfile === 'function';

  const securityItems: JSX.Element[] = [];

  if (securityProfiles?.browser?.id) {
    const browserDisplay = securityProfiles.browser.name || securityProfiles.browser.id;
    const browserContent = (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300">
        <Globe size={12} className="text-sky-300" />
        <span>Browser ({browserDisplay})</span>
      </span>
    );
    if (canNavigateToProfiles) {
      securityItems.push(
        <button
          key="browser-security-button"
          type="button"
          onClick={() => onNavigateToSecurityProfile?.('browser', securityProfiles.browser!.id)}
          className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300 hover:text-sky-200 hover:underline transition-colors"
        >
          {browserContent}
        </button>
      );
    } else {
      securityItems.push(
        <span key="browser-security-static" className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300">
          <Globe size={12} className="text-sky-300" />
          <span>Browser ({browserDisplay})</span>
        </span>
      );
    }
  }

  if (securityProfiles?.container?.id) {
    const containerDisplay = securityProfiles.container.name || securityProfiles.container.id;
    const details: string[] = [];
    if (containerDisplay) {
      details.push(containerDisplay);
    }
    if (securityProfiles.container.executionMode) {
      details.push(securityProfiles.container.executionMode);
    }
    if (securityProfiles.container.runtime) {
      details.push(securityProfiles.container.runtime);
    }
    const containerLabel = details.join(' • ');
    const containerContent = (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300">
        <TerminalIcon size={12} className="text-sky-300" />
        <span>{containerLabel ? `Container (${containerLabel})` : 'Container'}</span>
      </span>
    );
    if (canNavigateToProfiles) {
      securityItems.push(
        <button
          key="container-security-button"
          type="button"
          onClick={() =>
            onNavigateToSecurityProfile?.('container', securityProfiles.container!.id)
          }
          className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300 hover:text-sky-200 hover:underline transition-colors"
        >
          {containerContent}
        </button>
      );
    } else {
      securityItems.push(
        <span key="container-security-static" className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300">
          <TerminalIcon size={12} className="text-sky-300" />
          <span>{containerLabel ? `Container (${containerLabel})` : 'Container'}</span>
        </span>
      );
    }
  }

  const inlineInfo: Array<{ key: string; node: JSX.Element }> = [
    { key: 'agent', node: agentButton },
    ...securityItems.map((item, index) => ({
      key: `security-${index}`,
      node: item,
    })),
    ...(agentVersion !== null
      ? [{ key: 'version', node: <span className="text-slate-300">v{agentVersion}</span> }]
      : []),
    { key: 'provider', node: providerItem },
    { key: 'model', node: modelItem },
  ];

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
      (showImproveAgentButton && !isDefaultAgent && onRequestAgentImprovement));

  return (
    <div className="px-4 py-3 sm:px-6 sm:py-4 border-b border-slate-700 flex-shrink-0">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-lg font-semibold text-white truncate">{session.title}</h2>
            {renderDownloadButton}
          </div>
          {renderActionButtons ? (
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
        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
          <span>{formatTimestamp(session.startTime)}</span>
        </div>
        <div className="flex items-center gap-2 text-xs sm:text-sm text-slate-400 flex-wrap">
          {inlineInfo.map(({ key, node }, index) => (
            <Fragment key={key}>
              {index > 0 ? <span className="text-slate-600">•</span> : null}
              {node}
            </Fragment>
          ))}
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
