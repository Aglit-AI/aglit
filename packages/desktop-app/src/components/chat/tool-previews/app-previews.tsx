import { memo } from 'react';

import { AppWindow, MousePointer, Scroll, Type } from 'lucide-react';

import { ScreenshotPreview } from './screenshot-preview';

interface AppViewPreviewProps {
  appId?: string;
  appName?: string;
  reason?: string;
  screenshotUrl?: string;
  windowTitle?: string;
}

export const AppViewPreview = memo(
  ({ appId, appName, reason, screenshotUrl, windowTitle }: AppViewPreviewProps) => (
    <ScreenshotPreview
      title={appName ? `View App: ${appName}` : 'View App'}
      icon={<AppWindow size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {appId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">App ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {appId}
            </code>
          </div>
        )}
        {windowTitle && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Window:</span>
            <span className="text-slate-300 truncate max-w-[300px]">{windowTitle}</span>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  )
);
AppViewPreview.displayName = 'AppViewPreview';

interface AppClickPreviewProps {
  appId?: string;
  appName?: string;
  reason?: string;
  x?: number;
  y?: number;
  screenshotUrl?: string;
}

export const AppClickPreview = memo(
  ({ appId, appName, reason, x, y, screenshotUrl }: AppClickPreviewProps) => (
    <ScreenshotPreview
      title={appName ? `Click in ${appName}` : 'App Click'}
      icon={<MousePointer size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {appId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">App ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {appId}
            </code>
          </div>
        )}
        {x !== undefined && y !== undefined && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Coordinates:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
              ({x}, {y})
            </code>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  )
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
  ({ appId, appName, text, reason, screenshotUrl }: AppTypePreviewProps) => (
    <ScreenshotPreview
      title={appName ? `Type in ${appName}` : 'App Type'}
      icon={<Type size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {appId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">App ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {appId}
            </code>
          </div>
        )}
        <div className="rounded bg-purple-500/20 border border-purple-500/40 px-3 py-2">
          <span className="text-sm text-purple-200 font-mono">{text}</span>
        </div>
      </div>
    </ScreenshotPreview>
  )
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
  ({ appId, appName, reason, direction, amount, screenshotUrl }: AppScrollPreviewProps) => (
    <ScreenshotPreview
      title={appName ? `Scroll in ${appName}` : 'App Scroll'}
      icon={<Scroll size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {appId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">App ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {appId}
            </code>
          </div>
        )}
        {direction && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Direction:</span>
            <span className="text-slate-300 capitalize">{direction}</span>
          </div>
        )}
        {amount !== undefined && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Amount:</span>
            <span className="text-slate-300">{amount}px</span>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  )
);
AppScrollPreview.displayName = 'AppScrollPreview';
