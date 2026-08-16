import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import { AppWindow, MousePointer, Scroll, Type } from 'lucide-react';

import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';

const renderActionStatus = (actionLabel?: string) =>
  actionLabel ? (
    <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
  ) : undefined;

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
        status={renderActionStatus(actionLabel)}
        reason={reason}
        screenshotUrl={screenshotUrl}
      />
    );
  }
);
AppViewPreview.displayName = 'AppViewPreview';

interface AppClickPreviewProps {
  appId?: string;
  appName?: string;
  reason?: string;
  x?: number;
  y?: number;
  screenshotUrl?: string;
  frameSrc?: string | null;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
}

export const AppClickPreview = memo(
  ({
    appId,
    appName,
    reason,
    x,
    y,
    screenshotUrl,
    frameSrc,
    appIcon,
    displayName,
    actionLabel,
  }: AppClickPreviewProps) => {
    const { t } = useTypedTranslation();
    const coordinateBlock =
      x !== undefined && y !== undefined ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-black/55">{t('toolPreviews.app.coordinatesLabel')}</span>
          <code className="rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
            ({x}, {y})
          </code>
        </div>
      ) : null;

    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? t('toolPreviews.app.appClick')}
        icon={renderAppIcon(appIcon, <MousePointer size={12} />)}
        status={renderActionStatus(actionLabel)}
        reason={reason}
        screenshotUrl={frameSrc ?? screenshotUrl}
      >
        <div className="space-y-2 rounded-lg border border-black/10 bg-white/55 px-4 py-3 text-black">
          {appId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-black/55">{t('toolPreviews.app.appIdLabel')}</span>
              <code className="rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
                {appId}
              </code>
            </div>
          )}
          {coordinateBlock}
        </div>
      </ScreenshotPreview>
    );
  }
);
AppClickPreview.displayName = 'AppClickPreview';

interface AppTypePreviewProps {
  appId?: string;
  appName?: string;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
  text: string;
  reason?: string;
  screenshotUrl?: string;
}

export const AppTypePreview = memo(
  ({
    appName,
    appIcon,
    displayName,
    actionLabel,
    text,
    reason,
    screenshotUrl,
  }: AppTypePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? t('toolPreviews.app.appType')}
        icon={renderAppIcon(appIcon, <Type size={12} />)}
        status={renderActionStatus(actionLabel)}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-black/10 bg-white/55 px-3 py-2 text-black">
          <span className="font-mono text-xs text-black/75">{text}</span>
        </div>
      </ScreenshotPreview>
    );
  }
);
AppTypePreview.displayName = 'AppTypePreview';

interface AppScrollPreviewProps {
  appId?: string;
  appName?: string;
  appIcon?: string;
  displayName?: string;
  actionLabel?: string;
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

export const AppScrollPreview = memo(
  ({
    appId,
    appName,
    appIcon,
    displayName,
    actionLabel,
    reason,
    direction,
    amount,
    screenshotUrl,
  }: AppScrollPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={appName ?? displayName ?? t('toolPreviews.app.appScroll')}
        icon={renderAppIcon(appIcon, <Scroll size={12} />)}
        status={renderActionStatus(actionLabel)}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="space-y-2 rounded-lg border border-black/10 bg-white/55 px-4 py-3 text-black">
          {appId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-black/55">{t('toolPreviews.app.appIdLabel')}</span>
              <code className="rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
                {appId}
              </code>
            </div>
          )}
          {direction && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-black/55">{t('toolPreviews.app.directionLabel')}</span>
              <span className="capitalize text-black/75">{direction}</span>
            </div>
          )}
          {amount !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-black/55">{t('toolPreviews.app.amountLabel')}</span>
              <span className="text-black/75">{amount}px</span>
            </div>
          )}
        </div>
      </ScreenshotPreview>
    );
  }
);
AppScrollPreview.displayName = 'AppScrollPreview';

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
        status={renderActionStatus(actionLabel)}
        reason={reason}
      >
        <div className="space-y-2 rounded-lg border border-black/10 bg-white/55 px-4 py-3 text-sm text-black">
          {appName && (
            <div className="flex flex-col">
              <span className="text-black/55">{t('toolPreviews.app.appNameLabel')}</span>
              <span className="font-medium text-black/80">{appName}</span>
            </div>
          )}
          {appId && (
            <div className="flex flex-col">
              <span className="text-black/55">{t('toolPreviews.app.bundleIdLabel')}</span>
              <code className="rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
                {appId}
              </code>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-black/55">{t('toolPreviews.app.waitForLaunchLabel')}</span>
            <span className="font-medium text-black/75">
              {waitForLaunch ? t('toolPreviews.app.booleanYes') : t('toolPreviews.app.booleanNo')}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-black/55">{t('toolPreviews.app.bringToFrontLabel')}</span>
            <span className="font-medium text-black/75">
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
  success: 'border-emerald-200 bg-emerald-50/70',
  warning: 'border-amber-200 bg-amber-50/70',
  danger: 'border-rose-200 bg-rose-50/70',
  neutral: 'border-black/10 bg-white/70',
};

const STATUS_TEXT_CLASS: Record<StatusTone, string> = {
  success: 'text-emerald-800',
  warning: 'text-amber-800',
  danger: 'text-rose-800',
  neutral: 'text-black/75',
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
        status={renderActionStatus(actionLabel)}
        screenshotUrl={previewSource ?? undefined}
      >
        {summary && (
          <div className="whitespace-pre-line rounded-lg border border-black/10 bg-white/70 px-4 py-3 text-sm text-black/75">
            {summary}
          </div>
        )}
        <div className="space-y-3 rounded-lg border border-black/10 bg-white/55 px-4 py-3">
          {(appName || appId) && (
            <div className="space-y-1 text-sm">
              {appName && (
                <div className="flex flex-col">
                  <span className="text-black/55">{t('toolPreviews.app.appNameLabel')}</span>
                  <span className="font-medium text-black/80">{appName}</span>
                </div>
              )}
              {appId && (
                <div className="flex flex-col">
                  <span className="text-black/55">{t('toolPreviews.app.bundleIdLabel')}</span>
                  <code className="rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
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
                <div className="text-[10px] uppercase tracking-wide text-black/45">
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
          <div className="text-xs text-black/55">{message}</div>
        )}
      </ScreenshotPreview>
    );
  }
);
AppOpenResponsePreview.displayName = 'AppOpenResponsePreview';
