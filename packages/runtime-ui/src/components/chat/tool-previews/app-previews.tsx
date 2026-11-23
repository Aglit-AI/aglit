import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import { AppWindow } from 'lucide-react';

import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';

const renderAppIcon = (appIcon: string | undefined, fallback: ReactNode) =>
  appIcon ? (
    <ToolPillIcon
      src={appIcon}
      sizeClassName="h-3.5 w-3.5"
      className="rounded-sm"
      fallback={fallback}
    />
  ) : (
    fallback
  );

interface AppViewPreviewProps {
  appName?: string;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
  reason?: string;
  screenshotUrl?: string;
}

export const AppViewPreview = memo(
  ({ appName, appIcon, displayName, actionLabel, reason, screenshotUrl }: AppViewPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? t('toolPreviews.app.viewApp')}
        icon={renderAppIcon(appIcon, <AppWindow size={12} />)}
        actionLabel={actionLabel}
        reason={reason}
        screenshotUrl={screenshotUrl}
      />
    );
  }
);
AppViewPreview.displayName = 'AppViewPreview';

interface AppOpenRequestPreviewProps {
  appId?: string;
  appName?: string;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
  reason?: string;
  waitForLaunch?: boolean;
  activateApp?: boolean;
}

export const AppOpenRequestPreview = memo(
  ({
    appId,
    appName,
    appIcon,
    displayName,
    actionLabel,
    reason,
    waitForLaunch = true,
    activateApp = false,
  }: AppOpenRequestPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? t('toolPreviews.app.openApplication')}
        icon={renderAppIcon(appIcon, <AppWindow size={12} />)}
        actionLabel={actionLabel}
        reason={reason}
      >
        <div className="space-y-2 rounded-lg border tool-preview-border tool-preview-surface px-4 py-3 text-sm tool-preview-text">
          {appName && (
            <div className="flex flex-col">
              <span className="tool-preview-secondary">{t('toolPreviews.app.appNameLabel')}</span>
              <span className="font-medium tool-preview-secondary">{appName}</span>
            </div>
          )}
          {appId && (
            <div className="flex flex-col">
              <span className="tool-preview-secondary">{t('toolPreviews.app.bundleIdLabel')}</span>
              <code className="rounded tool-preview-raised px-2 py-0.5 font-mono text-xs tool-preview-secondary">
                {appId}
              </code>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="tool-preview-secondary">{t('toolPreviews.app.waitForLaunchLabel')}</span>
            <span className="font-medium tool-preview-secondary">
              {waitForLaunch ? t('toolPreviews.app.booleanYes') : t('toolPreviews.app.booleanNo')}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="tool-preview-secondary">{t('toolPreviews.app.bringToFrontLabel')}</span>
            <span className="font-medium tool-preview-secondary">
              {activateApp ? t('toolPreviews.app.booleanYes') : t('toolPreviews.app.booleanNo')}
            </span>
          </div>
        </div>
      </ScreenshotPreview>
    );
  }
);
AppOpenRequestPreview.displayName = 'AppOpenRequestPreview';

type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

const STATUS_CONTAINER_CLASS: Record<StatusTone, string> = {
  success: 'tool-preview-border-success tool-preview-bg-success',
  warning: 'tool-preview-border-warning tool-preview-bg-warning',
  danger: 'tool-preview-border-danger tool-preview-bg-danger',
  neutral: 'tool-preview-border tool-preview-surface',
};

const STATUS_TEXT_CLASS: Record<StatusTone, string> = {
  success: 'tool-preview-text-success',
  warning: 'tool-preview-text-warning',
  danger: 'tool-preview-text-danger',
  neutral: 'tool-preview-secondary',
};

interface StatusEntry {
  label: string;
  value: string;
  tone: StatusTone;
}

interface AppOpenResponsePreviewProps {
  appId?: string;
  appName?: string;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
  activateApp?: boolean;
  liveStreamEnabled?: boolean;
  launchConfirmed?: boolean;
  frontmost?: boolean | null;
  success?: boolean;
  summary?: string;
  message?: string;
  screenshotUrl?: string;
  streamFrameSrc?: string | null;
  streamIcon?: string | null;
}

export const AppOpenResponsePreview = memo(
  ({
    appId,
    appName,
    appIcon,
    displayName,
    actionLabel,
    activateApp = false,
    liveStreamEnabled = false,
    launchConfirmed,
    frontmost,
    success = true,
    summary,
    message,
    screenshotUrl,
    streamFrameSrc,
    streamIcon,
  }: AppOpenResponsePreviewProps) => {
    const { t } = useTypedTranslation();
    const statuses: StatusEntry[] = [];
    statuses.push({
      label: t('toolPreviews.app.statusLabel'),
      value: success
        ? t('toolPreviews.app.openedSuccessfully')
        : t('toolPreviews.app.failedToOpen'),
      tone: success ? 'success' : 'danger',
    });

    if (launchConfirmed === true) {
      statuses.push({
        label: t('toolPreviews.app.launchConfirmationLabel'),
        value: t('toolPreviews.app.windowsDetected'),
        tone: 'success',
      });
    } else if (launchConfirmed === false) {
      statuses.push({
        label: t('toolPreviews.app.launchConfirmationLabel'),
        value: t('toolPreviews.app.notDetectedYet'),
        tone: 'warning',
      });
    }

    if (frontmost === true) {
      statuses.push({
        label: t('toolPreviews.app.frontmostStatusLabel'),
        value: t('toolPreviews.app.confirmedFrontmost'),
        tone: 'success',
      });
    } else if (frontmost === false) {
      statuses.push({
        label: t('toolPreviews.app.frontmostStatusLabel'),
        value: t('toolPreviews.app.windowInBackground'),
        tone: 'warning',
      });
    } else if (activateApp) {
      statuses.push({
        label: t('toolPreviews.app.frontmostStatusLabel'),
        value: t('toolPreviews.app.macDidNotConfirmForegroundYet'),
        tone: 'neutral',
      });
    }

    statuses.push({
      label: t('toolPreviews.app.liveStreamLabel'),
      value: liveStreamEnabled
        ? t('toolPreviews.app.liveStreamEnabledForApp')
        : t('toolPreviews.app.bundleIdRequiredForStreaming'),
      tone: liveStreamEnabled ? 'success' : 'warning',
    });

    statuses.push({
      label: t('toolPreviews.app.focusRequestedLabel'),
      value: activateApp
        ? t('toolPreviews.app.agentAskedToActivateWindow')
        : t('toolPreviews.app.leaveBackgroundAsIs'),
      tone: 'neutral',
    });

    const title = success
      ? appName
        ? t('toolPreviews.app.openedAppTitle', { name: appName })
        : t('toolPreviews.app.openAppResult')
      : t('toolPreviews.app.openAppFailed');
    const previewSource = streamFrameSrc ?? screenshotUrl;

    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? title}
        icon={renderAppIcon(appIcon ?? streamIcon ?? undefined, <AppWindow size={12} />)}
        actionLabel={actionLabel}
        screenshotUrl={previewSource ?? undefined}
      >
        {summary && (
          <div className="whitespace-pre-line rounded-lg border tool-preview-border tool-preview-surface px-4 py-3 text-sm tool-preview-secondary">
            {summary}
          </div>
        )}
        <div className="space-y-3 rounded-lg border tool-preview-border tool-preview-surface px-4 py-3">
          {(appName || appId) && (
            <div className="space-y-1 text-sm">
              {appName && (
                <div className="flex flex-col">
                  <span className="tool-preview-secondary">{t('toolPreviews.app.appNameLabel')}</span>
                  <span className="font-medium tool-preview-secondary">{appName}</span>
                </div>
              )}
              {appId && (
                <div className="flex flex-col">
                  <span className="tool-preview-secondary">{t('toolPreviews.app.bundleIdLabel')}</span>
                  <code className="rounded tool-preview-raised px-2 py-0.5 font-mono text-xs tool-preview-secondary">
                    {appId}
                  </code>
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {statuses.map(status => (
              <div
                key={`${status.label}-${status.value}`}
                className={`rounded-md border px-3 py-2 ${STATUS_CONTAINER_CLASS[status.tone]}`}
              >
                <div className="text-[10px] uppercase tracking-wide tool-preview-secondary">
                  {status.label}
                </div>
                <div className={`text-sm font-medium ${STATUS_TEXT_CLASS[status.tone]}`}>
                  {status.value}
                </div>
              </div>
            ))}
          </div>
        </div>
        {message && (!summary || !summary.includes(message)) && (
          <div className="text-xs tool-preview-secondary">{message}</div>
        )}
      </ScreenshotPreview>
    );
  }
);
AppOpenResponsePreview.displayName = 'AppOpenResponsePreview';
