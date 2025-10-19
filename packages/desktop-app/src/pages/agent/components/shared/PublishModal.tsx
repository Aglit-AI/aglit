import type { ReactNode } from 'react';

import { ExternalLink, Loader2, Share2, Sparkles } from 'lucide-react';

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
}: PublishModalProps) {
  const busy = confirming || status === 'running';
  const shareReady = isPublished && publicChatUrl.trim().length > 0;
  const effectiveStatus = statusMessage && statusMessage.trim().length > 0 ? statusMessage : null;
  const effectiveError = errorMessage && errorMessage.trim().length > 0 ? errorMessage : null;
  const activeTab = tabs?.find(tab => tab.id === activeTabId);
  const baseTitle =
    agentName?.trim().length ? `Publish ${agentName.trim()}` : 'Publish Agent';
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

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={dialogTitle}
      maxWidth="5xl"
      contentClassName="px-4 sm:px-8 py-6 space-y-6"
    >
      {tabs?.length ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/60 pb-3">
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
                  className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${
                    isActive
                      ? 'border-slate-500 bg-slate-800 text-white shadow'
                      : 'border-transparent text-slate-300 hover:bg-slate-800/50'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          {activeTab?.description ? (
            <p className="text-xs text-slate-300/85">{activeTab.description}</p>
          ) : null}
        </div>
      ) : null}

      {children}

      {status === 'running' ? (
        <div className="rounded-xl border border-slate-700/40 bg-slate-900/50 px-4 py-3 text-xs text-slate-200">
          <div>{effectiveStatus ?? 'Provisioning secure access…'}</div>
          {typeof progress === 'number' ? (
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
              <div
                className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                style={{ width: `${Math.min(Math.max(progress, 8), 100)}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : effectiveStatus ? (
        <p className="text-xs text-slate-400">{effectiveStatus}</p>
      ) : null}

      {status === 'error' && effectiveError ? (
        <div className="rounded-xl border border-rose-600/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {effectiveError}
        </div>
      ) : null}

      {footerSlot ?? (
        <div className="flex flex-col gap-3 border-t border-slate-700/50 pt-4">
          {shareReady ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/40 bg-slate-900/45 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Public chat URL</p>
                  <p className="mt-1 truncate font-mono text-sm text-white">{publicChatUrl}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onCopyUrl}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70"
                  >
                    <Share2 className="h-3 w-3" />
                    {copiedUrl ? 'Copied!' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={onOpenUrl}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-md border border-slate-600/60 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800/70"
                >
                  Done
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                className="rounded-md border border-slate-600/60 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancel
              </button>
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
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
