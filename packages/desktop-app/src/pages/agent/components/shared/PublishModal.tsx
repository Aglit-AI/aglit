import type { ReactNode } from 'react';

import { ExternalLink, Loader2, Power, Share2, Sparkles } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';

interface PublishModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  confirming: boolean;
  status: 'idle' | 'running' | 'success' | 'error';
  statusMessage?: string;
  progress?: number;
  errorMessage?: string | null;
  agentName?: string | null;
  isPublished: boolean;
  publicChatUrl: string;
  onCopyUrl: () => void;
  onOpenUrl: () => void;
  copiedUrl: boolean;
  children?: ReactNode;
  tabs?: Array<{ id: string; label: string; description?: string }>;
  activeTabId?: string;
  onTabChange?: (id: string) => void;
  footerSlot?: ReactNode;
  onUnpublish?: () => void;
}

export function PublishModal({
  isOpen,
  onClose,
  onConfirm,
  confirming,
  status,
  statusMessage,
  progress,
  errorMessage,
  agentName,
  isPublished,
  publicChatUrl,
  onCopyUrl,
  onOpenUrl,
  copiedUrl,
  children,
  tabs,
  activeTabId,
  onTabChange,
  footerSlot,
  onUnpublish,
}: PublishModalProps) {
  const busy = confirming || status === 'running';
  const shareReady = isPublished && publicChatUrl.trim().length > 0;
  const effectiveStatus = statusMessage && statusMessage.trim().length > 0 ? statusMessage : null;
  const effectiveError = errorMessage && errorMessage.trim().length > 0 ? errorMessage : null;
  const activeTab = tabs?.find(tab => tab.id === activeTabId);
  const baseTitle = agentName?.trim().length ? agentName.trim() : 'Publish';
  const dialogTitle = activeTab ? `${baseTitle} · ${activeTab.label}` : baseTitle;

  const handleClose = () => {
    if (busy) {
      return;
    }
    onClose();
  };

  if (!isOpen) {
    return null;
  }

  const statusIndicatorClass =
    status === 'running'
      ? 'bg-amber-400 animate-pulse'
      : status === 'error'
        ? 'bg-rose-500'
        : isPublished
          ? 'bg-emerald-500'
          : 'bg-slate-500';

  const statusTitle =
    status === 'running'
      ? 'Working…'
      : status === 'error'
        ? 'Publish failed'
        : isPublished
          ? 'Public chat is live'
          : 'Public chat is offline';

  const statusDescription =
    status === 'running'
      ? (effectiveStatus ?? 'Provisioning secure access…')
      : status === 'error'
        ? 'Fix the issue below and try again.'
        : (effectiveStatus ??
          (isPublished
            ? 'Share the link below while your desktop app stays online.'
            : 'Publish to generate a shareable link.'));

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={dialogTitle}
      maxWidth="5xl"
      contentClassName="px-4 sm:px-8 py-6"
    >
      <div className="space-y-6 text-slate-200">
        {tabs?.length ? (
          <div className="border-b border-slate-700/50 -mt-2">
            <div className="flex gap-1">
              {tabs.map(tab => {
                const isActive = tab.id === activeTab?.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      if (!isActive) {
                        onTabChange?.(tab.id);
                      }
                    }}
                    className={`relative px-4 py-2.5 text-sm font-medium transition-colors ${
                      isActive ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                    {isActive && (
                      <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-500" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <section className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-4 sm:p-5">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <span className={`mt-1 inline-flex h-3 w-3 rounded-full ${statusIndicatorClass}`} />
                <div>
                  <p className="text-sm font-semibold text-white">{statusTitle}</p>
                  {statusDescription ? (
                    <p className="mt-1 text-xs text-slate-300/85">{statusDescription}</p>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={busy}
                  className="rounded-md border border-slate-600/60 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isPublished ? 'Close' : 'Cancel'}
                </button>
                {isPublished ? (
                  onUnpublish ? (
                    <button
                      type="button"
                      onClick={onUnpublish}
                      disabled={busy}
                      className="inline-flex items-center gap-2 rounded-md border border-rose-500/60 px-4 py-2 text-sm font-semibold text-rose-100 transition hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Power className="h-4 w-4" />
                      )}
                      <span>{busy ? 'Working…' : 'Unpublish'}</span>
                    </button>
                  ) : null
                ) : (
                  <GradientButton
                    onClick={onConfirm}
                    disabled={busy}
                    variant="primary"
                    className="px-4 py-2"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Publishing…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        <span>Publish</span>
                      </>
                    )}
                  </GradientButton>
                )}
              </div>
            </div>

            {/* Only show link section for Public Chat tab */}
            {activeTabId === 'public' && (
              <div className="rounded-xl border border-slate-700/40 bg-slate-950/60 px-4 py-3">
                {shareReady ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-300">
                        Public chat link
                      </p>
                      <p className="mt-1 truncate font-mono text-sm text-white">{publicChatUrl}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={onCopyUrl}
                        disabled={!shareReady || busy}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Share2 className="h-3 w-3" />
                        {copiedUrl ? 'Copied!' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={onOpenUrl}
                        disabled={!shareReady || busy}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Open
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 text-xs text-slate-300/80">
                    <Share2 className="h-3.5 w-3.5 text-slate-400" />
                    <span>Publish to generate a shareable link.</span>
                  </div>
                )}
              </div>
            )}

            {/* Show instructions for Anywhere Access tab */}
            {activeTabId === 'anywhere' && (
              <div className="rounded-xl border border-slate-700/40 bg-slate-950/60 px-4 py-3">
                <p className="text-xs text-slate-300/80">
                  Access your agents from the mobile app or app.aglit.ai by logging in with your
                  account.
                </p>
              </div>
            )}

            {status === 'running' && typeof progress === 'number' ? (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
                <div
                  className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                  style={{ width: `${Math.min(Math.max(progress, 8), 100)}%` }}
                />
              </div>
            ) : null}

            {status === 'error' && effectiveError ? (
              <div className="rounded-lg border border-rose-600/50 bg-rose-500/15 px-4 py-3 text-xs text-rose-100">
                {effectiveError}
              </div>
            ) : null}
          </div>
        </section>

        {children}

        {footerSlot ?? null}
      </div>
    </Dialog>
  );
}
