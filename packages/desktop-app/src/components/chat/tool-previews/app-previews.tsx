import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { AppWindow, MousePointer, Scroll, Type } from 'lucide-react';

import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';

interface AppViewPreviewProps {
  appId?: string;
  appName?: string;
  appIcon?: string;
  reason?: string;
  screenshotUrl?: string;
  windowTitle?: string;
}

export const AppViewPreview = memo(
  ({ appId, appName, appIcon, reason, screenshotUrl, windowTitle }: AppViewPreviewProps) => {
    const { t } = useTypedTranslation();
    const previewIcon = appIcon ? (
      <ToolPillIcon
        src={appIcon}
        sizeClassName="h-4 w-4"
        className="rounded-sm"
        fallback={<AppWindow size={16} />}
      />
    ) : (
      <AppWindow size={16} />
    );
    return (
      <ScreenshotPreview
        title={
          appName
            ? t('toolPreviews.app.viewAppWithName', { name: appName })
            : t('toolPreviews.app.viewApp')
        }
        icon={previewIcon}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {appId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.appIdLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {appId}
              </code>
            </div>
          )}
          {windowTitle && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.windowLabel')}</span>
              <span className="text-slate-300 truncate max-w-[300px]">{windowTitle}</span>
            </div>
          )}
        </div>
      </ScreenshotPreview>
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
  overlay?: { xPercent: number; yPercent: number } | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  streamId?: string | null;
  streamSessionId?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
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
    overlay,
    streamLabel,
    streamIcon,
    streamId,
    streamSessionId,
    resolveStreamById,
    resolveAssetUrl,
  }: AppClickPreviewProps) => {
    const { t } = useTypedTranslation();
    const coordinateBlock =
      x !== undefined && y !== undefined ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">{t('toolPreviews.app.coordinatesLabel')}</span>
          <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
            ({x}, {y})
          </code>
        </div>
      ) : null;

    if (frameSrc || streamId) {
      return (
        <div className="space-y-2">
          <ToolLiveStreamPreview
            title={
              appName
                ? t('toolPreviews.app.clickInWithName', { name: appName })
                : t('toolPreviews.app.appClick')
            }
            frameSrc={frameSrc ?? undefined}
            overlay={overlay ?? null}
            streamLabel={streamLabel ?? undefined}
            streamIcon={streamIcon ?? undefined}
            streamId={streamId ?? undefined}
            streamSessionId={streamSessionId ?? undefined}
            resolveStreamById={resolveStreamById}
            resolveAssetUrl={resolveAssetUrl}
            preferLiveStreamFrames
            hideHeader
            className="border-slate-700/60 bg-slate-950/60"
          />
          {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
          {appId || coordinateBlock ? (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2 text-sm">
              {appId && (
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">{t('toolPreviews.app.appIdLabel')}</span>
                  <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                    {appId}
                  </code>
                </div>
              )}
              {coordinateBlock}
            </div>
          ) : null}
        </div>
      );
    }

    return (
      <ScreenshotPreview
        title={
          appName
            ? t('toolPreviews.app.clickInWithName', { name: appName })
            : t('toolPreviews.app.appClick')
        }
        icon={<MousePointer size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {appId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.appIdLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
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
  text: string;
  reason?: string;
  screenshotUrl?: string;
}

export const AppTypePreview = memo(
  ({ appName, text, reason, screenshotUrl }: AppTypePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={
          appName
            ? t('toolPreviews.app.typeInWithName', { name: appName })
            : t('toolPreviews.app.appType')
        }
        icon={<Type size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded bg-sky-500/20 border border-sky-500/40 px-3 py-2">
          <span className="text-xs text-sky-200 font-mono">{text}</span>
        </div>
      </ScreenshotPreview>
    );
  }
);
AppTypePreview.displayName = 'AppTypePreview';

interface AppScrollPreviewProps {
  appId?: string;
  appName?: string;
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

export const AppScrollPreview = memo(
  ({ appId, appName, reason, direction, amount, screenshotUrl }: AppScrollPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={
          appName
            ? t('toolPreviews.app.scrollInWithName', { name: appName })
            : t('toolPreviews.app.appScroll')
        }
        icon={<Scroll size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {appId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.appIdLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {appId}
              </code>
            </div>
          )}
          {direction && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.directionLabel')}</span>
              <span className="text-slate-300 capitalize">{direction}</span>
            </div>
          )}
          {amount !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.app.amountLabel')}</span>
              <span className="text-slate-300">{amount}px</span>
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
  reason?: string;
  waitForLaunch?: boolean;
  activateApp?: boolean;
}

export const AppOpenRequestPreview = memo(
  ({
    appId,
    appName,
    reason,
    waitForLaunch = true,
    activateApp = false,
  }: AppOpenRequestPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-blue-300">
          <AppWindow size={16} />
          <span className="font-medium">{t('toolPreviews.app.openApplication')}</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2 text-sm">
          {appName && (
            <div className="flex flex-col">
              <span className="text-slate-500">{t('toolPreviews.app.appNameLabel')}</span>
              <span className="text-slate-200 font-medium">{appName}</span>
            </div>
          )}
          {appId && (
            <div className="flex flex-col">
              <span className="text-slate-500">{t('toolPreviews.app.bundleIdLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {appId}
              </code>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-slate-500">{t('toolPreviews.app.waitForLaunchLabel')}</span>
            <span className="text-slate-200 font-medium">
              {waitForLaunch ? t('toolPreviews.app.booleanYes') : t('toolPreviews.app.booleanNo')}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">{t('toolPreviews.app.bringToFrontLabel')}</span>
            <span className="text-slate-200 font-medium">
              {activateApp ? t('toolPreviews.app.booleanYes') : t('toolPreviews.app.booleanNo')}
            </span>
          </div>
        </div>
      </div>
    );
  }
);
AppOpenRequestPreview.displayName = 'AppOpenRequestPreview';

type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

const STATUS_CONTAINER_CLASS: Record<StatusTone, string> = {
  success: 'border-emerald-500/30 bg-emerald-500/5',
  warning: 'border-amber-400/30 bg-amber-500/5',
  danger: 'border-rose-500/30 bg-rose-500/5',
  neutral: 'border-slate-700/60 bg-slate-900/60',
};

const STATUS_TEXT_CLASS: Record<StatusTone, string> = {
  success: 'text-emerald-200',
  warning: 'text-amber-200',
  danger: 'text-rose-200',
  neutral: 'text-slate-200',
};

interface StatusEntry {
  label: string;
  value: string;
  tone: StatusTone;
}

interface AppOpenResponsePreviewProps {
  appId?: string;
  appName?: string;
  activateApp?: boolean;
  liveStreamEnabled?: boolean;
  launchConfirmed?: boolean;
  frontmost?: boolean | null;
  success?: boolean;
  summary?: string;
  message?: string;
  screenshotUrl?: string;
  streamFrameSrc?: string | null;
  streamOverlay?: { xPercent: number; yPercent: number } | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  streamId?: string | null;
  streamSessionId?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
}

export const AppOpenResponsePreview = memo(
  ({
    appId,
    appName,
    activateApp = false,
    liveStreamEnabled = false,
    launchConfirmed,
    frontmost,
    success = true,
    summary,
    message,
    screenshotUrl,
    streamFrameSrc,
    streamOverlay,
    streamLabel,
    streamIcon,
    streamId,
    streamSessionId,
    resolveStreamById,
    resolveAssetUrl,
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

    const headerTone = success ? 'text-emerald-300' : 'text-rose-300';
    const title = success
      ? appName
        ? t('toolPreviews.app.openedAppTitle', { name: appName })
        : t('toolPreviews.app.openAppResult')
      : t('toolPreviews.app.openAppFailed');
    const previewSource = streamFrameSrc ?? screenshotUrl;
    const showStreamPreview = Boolean(previewSource || streamLabel || streamId);

    return (
      <div className="space-y-3">
        <div className={`flex items-center gap-2 ${headerTone}`}>
          <AppWindow size={16} />
          <span className="font-medium">{title}</span>
        </div>
        {showStreamPreview && (
          <ToolLiveStreamPreview
            title={t('toolPreviews.app.appStream')}
            frameSrc={previewSource}
            overlay={streamOverlay ?? null}
            streamLabel={streamLabel ?? undefined}
            streamIcon={streamIcon ?? undefined}
            streamId={streamId ?? undefined}
            streamSessionId={streamSessionId ?? undefined}
            resolveStreamById={resolveStreamById}
            resolveAssetUrl={resolveAssetUrl}
            preferLiveStreamFrames
            emptyLabel={t('toolPreviews.app.waitingForLiveStreamFrame')}
          />
        )}
        {summary && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 text-sm text-slate-200 whitespace-pre-line">
            {summary}
          </div>
        )}
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-3">
          {(appName || appId) && (
            <div className="space-y-1 text-sm">
              {appName && (
                <div className="flex flex-col">
                  <span className="text-slate-500">{t('toolPreviews.app.appNameLabel')}</span>
                  <span className="text-slate-200 font-medium">{appName}</span>
                </div>
              )}
              {appId && (
                <div className="flex flex-col">
                  <span className="text-slate-500">{t('toolPreviews.app.bundleIdLabel')}</span>
                  <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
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
                <div className="text-[10px] uppercase tracking-wide text-slate-400">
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
          <div className="text-xs text-slate-400">{message}</div>
        )}
      </div>
    );
  }
);
AppOpenResponsePreview.displayName = 'AppOpenResponsePreview';
