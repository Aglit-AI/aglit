import type { SessionConversation } from '@aglit-ai/types';
import { Download, Sparkles } from 'lucide-react';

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
}: SessionViewerHeaderProps) {
  return (
    <div className="p-4 sm:p-6 border-b border-slate-700 flex-shrink-0">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-semibold text-white truncate">{session.title}</h2>
          <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-2">
            <span className="font-mono text-slate-400">Session ID: {session.id}</span>
            <span>•</span>
            <span>{formatTimestamp(session.startTime)}</span>
          </div>
          <div className="flex items-center gap-3 mt-3 text-sm text-slate-400">
            <button
              type="button"
              onClick={onAgentClick}
              className="text-blue-400 hover:text-blue-300 hover:underline transition-colors"
            >
              {session.agentName}
            </button>
            <span>•</span>
            <div className="flex items-center gap-1.5">
              {getProviderIcon(providerLabel)}
              <span className="capitalize">{providerLabel}</span>
            </div>
            <span>•</span>
            <span className="capitalize">{modelLabel}</span>
          </div>
        </div>
        <div className="flex w-full flex-col gap-3 lg:w-72 lg:flex-shrink-0 lg:items-end">
          <div className="flex justify-end gap-2">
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
