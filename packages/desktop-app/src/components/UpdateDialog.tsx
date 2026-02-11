import { useTypedTranslation } from '@/i18n';

import React, { memo, useEffect, useRef, useState } from 'react';

import {
  AlertCircle,
  AlertTriangle,
  CheckCircle,
  Clock,
  Download,
  RotateCw,
  Sparkles,
} from 'lucide-react';

import { Dialog } from './Dialog';
import { UpdateInfo, UpdateProgress } from './UpdateNotification';

interface UpdateDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onDownload: () => Promise<{ success: boolean; error?: string } | void>;
  onInstall: () => Promise<{ success: boolean; error?: string } | void>;
  onSnooze: () => void;
  updateInfo?: UpdateInfo;
  progress?: UpdateProgress;
  isDownloading: boolean;
  isDownloaded: boolean;
  error?: string;
  isRequired?: boolean;
}

export const UpdateDialog = memo(function UpdateDialog({
  isOpen,
  onClose,
  onDownload,
  onInstall,
  onSnooze,
  updateInfo,
  progress,
  isDownloading,
  isDownloaded,
  error,
  isRequired,
}: UpdateDialogProps) {
  const { t } = useTypedTranslation();
  const [isProcessing, setIsProcessing] = useState(false);
  const [displayProgressPercent, setDisplayProgressPercent] = useState(0);
  const latestRealPercentRef = useRef(0);
  const lastRealProgressAtRef = useRef(0);

  // Reset processing state when dialog opens/closes or phases change
  useEffect(() => {
    if (!isOpen) setIsProcessing(false);
  }, [isOpen]);

  useEffect(() => {
    if (error || isDownloading || isDownloaded) {
      setIsProcessing(false);
    }
  }, [error, isDownloading, isDownloaded]);

  useEffect(() => {
    if (!isDownloading) {
      setDisplayProgressPercent(0);
      latestRealPercentRef.current = 0;
      lastRealProgressAtRef.current = 0;
      return;
    }

    const realPercent = Number(progress?.percent);
    if (Number.isFinite(realPercent) && realPercent >= 0) {
      const clamped = Math.min(99, Math.max(0, realPercent));
      latestRealPercentRef.current = clamped;
      lastRealProgressAtRef.current = Date.now();
      setDisplayProgressPercent(prev => Math.max(prev, clamped));
      return;
    }

    // Track initial download start so we can detect stale progress streams.
    if (lastRealProgressAtRef.current === 0) {
      lastRealProgressAtRef.current = Date.now();
    }
  }, [isDownloading, progress?.percent]);

  useEffect(() => {
    if (!isDownloading) {
      return;
    }

    const STALL_DELAY_MS = 4000;
    const TICK_MS = 900;

    const timer = window.setInterval(() => {
      const stalledForMs = Date.now() - lastRealProgressAtRef.current;
      if (stalledForMs < STALL_DELAY_MS) {
        return;
      }

      setDisplayProgressPercent(prev => {
        const base = Math.max(prev, latestRealPercentRef.current);
        const cap = latestRealPercentRef.current > 0 ? 99 : 88;
        if (base >= cap) {
          return base;
        }

        const step = base < 20 ? 1.6 : base < 45 ? 1.1 : base < 70 ? 0.7 : 0.3;
        return Math.min(cap, Number((base + step).toFixed(2)));
      });
    }, TICK_MS);

    return () => window.clearInterval(timer);
  }, [isDownloading]);

  // Guard against backend no-op responses that never emit a state event.
  useEffect(() => {
    if (!isProcessing) return;

    const timeoutId = window.setTimeout(() => {
      if (!isDownloading && !isDownloaded && !error) {
        setIsProcessing(false);
      }
    }, 5000);

    return () => window.clearTimeout(timeoutId);
  }, [isProcessing, isDownloading, isDownloaded, error]);

  const handleDownload = async () => {
    setIsProcessing(true);
    const result = await onDownload();
    if (!result || !result.success) {
      setIsProcessing(false);
    }
    // If success, isDownloading will become true and UI updates
  };

  const handleInstall = async () => {
    console.log('[UpdateDialog] handleInstall called');
    setIsProcessing(true);
    try {
      console.log('[UpdateDialog] Calling onInstall()...');
      const result = await onInstall();
      console.log('[UpdateDialog] onInstall result:', result);
      if (!result || !result.success) {
        setIsProcessing(false);
      }
    } catch (error) {
      console.error('[UpdateDialog] handleInstall error:', error);
      setIsProcessing(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // Strip HTML tags from release notes for safer display

  const renderContent = () => {
    const effectiveProgressPercent =
      progress && Number.isFinite(progress.percent)
        ? Math.max(displayProgressPercent, Math.min(99, Math.max(0, progress.percent)))
        : displayProgressPercent;

    if (error) {
      return (
        <div className="space-y-6 text-center py-4">
          <div className="mx-auto h-16 w-16 rounded-full bg-red-500/20 flex items-center justify-center mb-4">
            <AlertCircle className="h-8 w-8 text-red-500" />
          </div>
          <h3 className="text-xl font-bold text-white">{t('common.update.updateFailed')}</h3>
          <p className="text-red-200/80">{error}</p>
          <div className="pt-4">
            <button
              onClick={onClose}
              className="px-6 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white font-medium transition-colors"
            >
              {t('common.action.close')}
            </button>
          </div>
        </div>
      );
    }

    if (isDownloaded) {
      return (
        <div className="space-y-6">
          <div className="flex flex-col items-center justify-center py-4 text-center">
            <div className="h-16 w-16 rounded-full bg-green-500/20 flex items-center justify-center mb-4 animate-bounce-subtle">
              <CheckCircle className="h-8 w-8 text-green-500" />
            </div>
            <h3 className="text-xl font-bold text-white">{t('common.update.updateReady')}!</h3>
            <p className="text-blue-200/80 mt-2">
              {t('common.update.versionReadyToInstall', { version: updateInfo?.version })}
            </p>
          </div>
          {isRequired && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/15 border border-red-500/30 justify-center">
              <AlertTriangle className="h-4 w-4 text-red-400 flex-shrink-0" />
              <span className="text-sm font-medium text-red-300">
                {t('common.update.requiredByOrganization')}
              </span>
            </div>
          )}
          <div className="flex justify-center gap-3 pt-4 border-t border-blue-400/20">
            {!isRequired && (
              <button
                onClick={onSnooze}
                disabled={isProcessing}
                className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
              >
                {t('common.update.notNow')}
              </button>
            )}
            <button
              onClick={handleInstall}
              disabled={isProcessing}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-green-600 via-green-500 to-emerald-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(34,197,94,0.4)] hover:shadow-[0_0_60px_rgba(34,197,94,0.8)] hover:scale-105 transition-all duration-300 border border-green-400/40"
            >
              {isProcessing ? (
                <RotateCw className="h-5 w-5 animate-spin" />
              ) : (
                <Sparkles className="h-5 w-5" />
              )}
              <span>{t('common.update.restartAndInstall')}</span>
            </button>
          </div>
        </div>
      );
    }

    if (isDownloading) {
      return (
        <div className="space-y-6 py-4">
          <div className="text-center space-y-2">
            <h3 className="text-lg font-semibold text-white">
              {t('common.update.downloadingUpdate')}...
            </h3>
            <p className="text-sm text-blue-200/70">{t('common.update.downloadingPleaseWait')}</p>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs text-blue-200/80 font-medium">
              <span>
                {Math.round(effectiveProgressPercent) > 0
                  ? `${Math.round(effectiveProgressPercent)}%`
                  : t('common.update.starting')}
              </span>
              <span>
                {progress
                  ? `${formatBytes(progress.transferred)} / ${formatBytes(progress.total)}`
                  : ''}
              </span>
            </div>
            <div className="h-4 w-full bg-slate-900/50 rounded-full overflow-hidden border border-blue-500/20 p-0.5">
              <div
                className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 rounded-full transition-all duration-300 ease-out shadow-[0_0_10px_rgba(59,130,246,0.5)]"
                style={{ width: `${effectiveProgressPercent}%` }}
              />
            </div>
            <div className="text-center text-xs text-blue-200/50">
              {progress
                ? `${(progress.bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`
                : t('common.update.calculating')}
            </div>
          </div>

          <div className="flex justify-center pt-4">
            <button
              onClick={onClose} // Allow hiding the dialog while downloading
              className="px-4 py-2 text-sm text-slate-400 hover:text-slate-200 transition-colors"
            >
              {t('common.update.hide')}
            </button>
          </div>
        </div>
      );
    }

    // Update Available State
    return (
      <div className="space-y-6">
        {isRequired && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/15 border border-red-500/30">
            <AlertTriangle className="h-4 w-4 text-red-400 flex-shrink-0" />
            <span className="text-sm font-medium text-red-300">
              {t('common.update.requiredByOrganization')}
            </span>
          </div>
        )}
        <div className="bg-slate-900/50 rounded-xl border border-blue-500/20 p-4 max-h-60 overflow-y-auto custom-scrollbar">
          <div className="flex items-center gap-2 mb-3">
            <span className="px-2 py-1 rounded bg-blue-500/20 border border-blue-500/30 text-blue-200 text-xs font-bold">
              v{updateInfo?.version}
            </span>
            {isRequired && (
              <span className="px-2 py-1 rounded bg-red-500/20 border border-red-500/30 text-red-300 text-xs font-bold">
                {t('common.update.requiredUpdate')}
              </span>
            )}
            {updateInfo?.releaseDate && (
              <span className="text-xs text-blue-200/50">
                Released: {new Date(updateInfo.releaseDate).toLocaleDateString()}
              </span>
            )}
          </div>
          <div className="prose prose-invert prose-sm max-w-none">
            {updateInfo?.releaseNotes ? (
              <div
                dangerouslySetInnerHTML={{ __html: updateInfo.releaseNotes }}
                className="text-blue-100/80 leading-relaxed"
              />
            ) : (
              <p className="text-blue-100/80 italic">{t('common.update.newFeaturesAvailable')}</p>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-4 border-t border-blue-400/20">
          {!isRequired && (
            <button
              onClick={onSnooze}
              disabled={isProcessing}
              className="px-5 py-2.5 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300 flex items-center gap-2"
            >
              <Clock className="h-4 w-4" />
              <span>{t('common.update.remindTomorrow')}</span>
            </button>
          )}
          <button
            onClick={handleDownload}
            disabled={isProcessing}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-2.5 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40"
          >
            {isProcessing ? (
              <RotateCw className="h-5 w-5 animate-spin" />
            ) : (
              <Download className="h-5 w-5" />
            )}
            <span>{t('common.update.updateNow')}</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={isRequired ? () => {} : onClose}
      title={
        isDownloaded
          ? t('common.update.updateReady')
          : isDownloading
            ? t('common.update.updating')
            : t('common.update.updateAvailableTitle')
      }
      maxWidth="md"
      showCloseButton={!isDownloading && !isRequired}
    >
      {renderContent()}
    </Dialog>
  );
});

interface UpdateDialogContainerProps {
  notifications: Array<{
    id: string;
    type: 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
    updateInfo?: UpdateInfo;
    progress?: UpdateProgress;
    error?: string;
  }>;
  onRemoveNotification: (id: string) => void;
  onDownload: () => Promise<{ success: boolean; error?: string } | void>;
  onInstall: () => Promise<{ success: boolean; error?: string } | void>;
}

const SNOOZE_KEY = 'aglit-update-snooze-until';

export const UpdateDialogContainer = memo(function UpdateDialogContainer({
  notifications,
  onRemoveNotification: _onRemoveNotification,
  onDownload,
  onInstall,
}: UpdateDialogContainerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [snoozedUntil, setSnoozedUntil] = useState<number>(() => {
    const stored = localStorage.getItem(SNOOZE_KEY);
    return stored ? parseInt(stored, 10) : 0;
  });

  // Determine the active state from notifications
  // Prioritize: Downloaded > Downloading > Error > Available > Checking
  const activeNotification = React.useMemo(() => {
    const priorityMap = {
      downloaded: 4,
      downloading: 3,
      error: 2,
      available: 1,
      checking: 0,
    };

    return notifications
      .filter(n => n.type !== 'checking') // Don't show dialog for just checking
      .sort((a, b) => priorityMap[b.type] - priorityMap[a.type])[0];
  }, [notifications]);

  const isRequired = activeNotification?.updateInfo?.isRequired ?? false;

  useEffect(() => {
    if (!activeNotification) {
      setIsOpen(false);
      return;
    }

    // Required updates always force the dialog open, skip snooze
    if (isRequired) {
      setIsOpen(true);
      return;
    }

    // Check snooze
    if (activeNotification.type === 'available') {
      if (Date.now() < snoozedUntil) {
        console.log('Update dialog snoozed until', new Date(snoozedUntil));
        setIsOpen(false);
        return;
      }
    }

    // Force open if downloaded (user might have snoozed the available prompt, but if it's ready, show it?
    // Or maybe user manually initiated download?)
    // Actually, if it's 'downloading' or 'downloaded', it means the user likely initiated it or it auto-downloaded.
    // If auto-downloaded, we should probably respect snooze if we haven't asked yet?
    // But usually auto-download happens after user approval in some apps.
    // Here, downloadUpdate is manual. So if it's downloading/downloaded, user initiated it, so show dialog.
    setIsOpen(true);
  }, [activeNotification, snoozedUntil, isRequired]);

  const handleClose = () => {
    if (isRequired) return; // Required updates cannot be dismissed
    setIsOpen(false);
    // We don't remove notification here, just hide dialog.
    // Notification state remains in useAutoUpdater hook.
  };

  const handleSnooze = () => {
    if (isRequired) return; // Required updates cannot be snoozed
    const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
    localStorage.setItem(SNOOZE_KEY, tomorrow.toString());
    setSnoozedUntil(tomorrow);
    setIsOpen(false);
  };

  if (!activeNotification) return null;

  return (
    <UpdateDialog
      isOpen={isOpen}
      onClose={handleClose}
      onDownload={onDownload}
      onInstall={onInstall}
      onSnooze={handleSnooze}
      updateInfo={activeNotification.updateInfo}
      progress={activeNotification.progress}
      isDownloading={activeNotification.type === 'downloading'}
      isDownloaded={activeNotification.type === 'downloaded'}
      error={activeNotification.error}
      isRequired={isRequired}
    />
  );
});
