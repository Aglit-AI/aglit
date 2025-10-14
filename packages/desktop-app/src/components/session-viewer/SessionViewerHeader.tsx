import { Fragment, useMemo } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Download, Sparkles, Globe, Terminal as TerminalIcon } from 'lucide-react';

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
    container?: { id: string; name?: string | null };
  };
  onNavigateToSecurityProfile?: (type: 'browser' | 'container', profileId: string) => void;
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
      className="flex items-center gap-1.5 text-blue-400 hover:text-blue-300 hover:underline transition-colors"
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
    <div className="flex items-center gap-1.5">
      {getProviderIcon(providerLabel)}
      <span className="capitalize whitespace-nowrap">{providerLabel}</span>
    </div>
  );

  const modelItem = <span className="capitalize whitespace-nowrap">{modelLabel}</span>;

  const infoItems = [agentButton];
  if (agentVersion !== null) {
    infoItems.push(<span key="version">v{agentVersion}</span>);
  }
  infoItems.push(providerItem, modelItem);

  const securityBadges = useMemo(() => {
    const badges: Array<{
      key: string;
      label: string;
      display: string;
      icon: JSX.Element;
      onClick?: () => void;
    }> = [];
    const canNavigate = typeof onNavigateToSecurityProfile === 'function';

    if (securityProfiles?.browser?.id) {
      const displayName = securityProfiles.browser.name || securityProfiles.browser.id;
      badges.push({
        key: `browser-${securityProfiles.browser.id}`,
        label: 'Browser Profile',
        display: displayName,
        icon: <Globe size={12} className="text-emerald-300" />,
        onClick: canNavigate
          ? () => onNavigateToSecurityProfile?.('browser', securityProfiles.browser!.id)
          : undefined,
      });
    }

    if (securityProfiles?.container?.id) {
      const displayName = securityProfiles.container.name || securityProfiles.container.id;
      badges.push({
        key: `container-${securityProfiles.container.id}`,
        label: 'Container Profile',
        display: displayName,
        icon: <TerminalIcon size={12} className="text-emerald-300" />,
        onClick: canNavigate
          ? () => onNavigateToSecurityProfile?.('container', securityProfiles.container!.id)
          : undefined,
      });
    }

    return badges;
  }, [onNavigateToSecurityProfile, securityProfiles]);

  return (
    <div className="p-4 sm:p-6 border-b border-slate-700 flex-shrink-0">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-semibold text-white truncate">{session.title}</h2>
          <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-2">
            <span>{formatTimestamp(session.startTime)}</span>
          </div>
          <div className="flex items-center gap-2 mt-3 text-sm text-slate-400 flex-wrap">
            {infoItems.map((item, index) => (
              <Fragment key={index}>
                {index > 0 ? <span>•</span> : null}
                {item}
              </Fragment>
            ))}
          </div>
          {securityBadges.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-300">
              <span className="uppercase tracking-wide text-slate-500">Security</span>
              {securityBadges.map(badge => (
                badge.onClick ? (
                  <button
                    key={badge.key}
                    type="button"
                    onClick={badge.onClick}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-100 hover:border-emerald-400/60 hover:text-emerald-50"
                  >
                    {badge.icon}
                    <span>{badge.display}</span>
                  </button>
                ) : (
                  <span
                    key={badge.key}
                    className="inline-flex items-center gap-1 rounded-full border border-slate-700/40 bg-slate-800/40 px-2 py-1 text-[11px] font-medium text-slate-300"
                  >
                    {badge.icon}
                    <span>{badge.display}</span>
                  </span>
                )
              ))}
            </div>
          )}
        </div>
        <div className="flex w-full flex-col gap-3 lg:w-72 lg:flex-shrink-0 lg:items-end lg:max-w-[25%]">
          <div className="flex justify-end gap-2 flex-wrap">
            {!hideActionButtons &&
            showImproveAgentButton &&
            !isDefaultAgent &&
            onRequestAgentImprovement ? (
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
            {!hideActionButtons && (
              <button
                type="button"
                onClick={onOpenExportDialog}
                disabled={!canExport}
                className={`inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-800/40 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors ${
                  canExport
                    ? 'hover:bg-slate-800/70 focus:outline-none focus:ring-2 focus:ring-blue-500/40'
                    : 'opacity-40 cursor-not-allowed'
                }`}
              >
                <Download size={16} />
                <span className="hidden sm:inline">Export</span>
              </button>
            )}
          </div>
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
      </div>
    </div>
  );
}
