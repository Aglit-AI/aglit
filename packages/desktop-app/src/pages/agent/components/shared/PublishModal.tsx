import { useTypedTranslation } from '@/i18n';

import type { ReactNode } from 'react';

import { Loader2, Power, Sparkles } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';
import { RemoteChatLinkCard } from './RemoteChatLinkCard';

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
  onCopyUrl: (url?: string) => void;
  onOpenUrl: (url?: string) => void;
  copiedUrl: boolean;
  children?: ReactNode;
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
  footerSlot,
  onUnpublish,
}: PublishModalProps) {
  const { t } = useTypedTranslation();
  const busy = confirming || status === 'running';
  const effectiveStatus = statusMessage && statusMessage.trim().length > 0 ? statusMessage : null;
  const effectiveError = errorMessage && errorMessage.trim().length > 0 ? errorMessage : null;
  const dialogTitle = agentName?.trim().length ? agentName.trim() : t('common.publish.publish');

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
      ? t('common.publish.working')
      : status === 'error'
        ? t('common.publish.publishFailed')
        : isPublished
          ? t('common.publish.remoteChatLive')
          : t('common.publish.remoteChatOffline');

  const statusDescription =
    status === 'running'
      ? (effectiveStatus ?? t('common.publish.provisioningAccess'))
      : status === 'error'
        ? t('common.publish.fixIssueAndRetry')
        : (effectiveStatus ??
          (isPublished
            ? t('common.publish.shareWhileOnline')
            : t('common.publish.publishToGenerate')));

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={dialogTitle}
      maxWidth="5xl"
      contentClassName="px-4 sm:px-8 py-6"
    >
      <div className="space-y-6 text-slate-200">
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
                  {isPublished ? t('common.action.close') : t('common.action.cancel')}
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
                      <span>
                        {busy ? t('common.publish.working') : t('common.publish.unpublish')}
                      </span>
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
                        <span>{t('common.publish.publishing')}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        <span>{t('common.publish.publish')}</span>
                      </>
                    )}
                  </GradientButton>
                )}
              </div>
            </div>

            <RemoteChatLinkCard
              url={publicChatUrl}
              isReady={isPublished}
              copied={copiedUrl}
              busy={busy}
              onCopy={onCopyUrl}
              onOpen={onOpenUrl}
            />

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
