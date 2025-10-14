import { Fragment, useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Download, ClipboardList, Globe, Sparkles, Terminal as TerminalIcon, Share2 } from 'lucide-react';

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

  const showPrimaryActions =
    (!hideActionButtons && (onPublishSession || onEvaluateSession)) || Boolean(enhancementSummary);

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
          className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300 hover:text-sky-200 transition-colors"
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
          className="inline-flex items-center gap-1 whitespace-nowrap text-sky-300 hover:text-sky-200 transition-colors"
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

  const inlineInfo: JSX.Element[] = [
    agentButton,
    ...securityItems,
    ...(agentVersion !== null
      ? [<span key="version" className="text-slate-300">v{agentVersion}</span>]
      : []),
    providerItem,
    modelItem,
  ];

  const renderDownloadButton =
    !hideActionButtons && onOpenExportDialog
      ? (
          <button
            type="button"
            onClick={onOpenExportDialog}
            disabled={!canExport}
            className={`inline-flex items-center gap-1.5 rounded-md border border-slate-700/70 bg-slate-800/40 px-2.5 py-1.5 text-xs font-medium transition-colors ${
              canExport
                ? 'text-slate-200 hover:bg-slate-800/80 focus:outline-none focus:ring-2 focus:ring-blue-500/40'
                : 'text-slate-500 opacity-50 cursor-not-allowed'
            }`}
          >
            <Download size={14} />
            <span className="hidden sm:inline">Download</span>
            <span className="sm:hidden">DL</span>
          </button>
        )
      : null;

  return (
    <div className="px-4 py-3 sm:px-6 sm:py-4 border-b border-slate-700 flex-shrink-0">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-white truncate">{session.title}</h2>
            {renderDownloadButton}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-2">
            <span>{formatTimestamp(session.startTime)}</span>
          </div>
          <div className="flex items-center gap-2 mt-2 text-xs sm:text-sm text-slate-400 flex-wrap">
            {inlineInfo.map((item, index) => (
              <Fragment key={index}>{item}</Fragment>
            ))}
          </div>
        </div>
        {showPrimaryActions ? (
          <div className="flex w-full flex-col gap-3 lg:w-80 lg:flex-shrink-0 lg:items-end lg:max-w-[26%]">
            {!hideActionButtons ? (
              <div className="flex justify-end gap-2 flex-wrap">
                {onPublishSession ? (
                  <GradientButton
                    onClick={onPublishSession}
                    disabled={publishDisabled || publishLoading}
                    variant="primary"
                    size="sm"
                    className="min-w-[110px]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Share2 size={16} className={publishLoading ? 'animate-pulse' : ''} />
                      <span>{publishLoading ? 'Opening…' : 'Publish'}</span>
                    </span>
                  </GradientButton>
                ) : null}
                {onEvaluateSession ? (
                  <GradientButton
                    onClick={onEvaluateSession}
                    disabled={evaluateDisabled || evaluateLoading}
                    variant="secondary"
                    size="sm"
                    className="min-w-[110px]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <ClipboardList size={16} className={evaluateLoading ? 'animate-pulse' : ''} />
                      <span>{evaluateLoading ? 'Evaluating…' : 'Evaluate'}</span>
                    </span>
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
                    size="sm"
                    className="min-w-[110px]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Sparkles size={16} />
                      <span>Enhance</span>
                    </span>
                  </GradientButton>
                ) : null}
              </div>
            ) : null}
            {enhancementSummary ? (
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
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
