import { memo } from 'react';

import { Camera, Code, ExternalLink, Globe, MousePointer, Scroll, Type } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import { ScreenshotPreview } from './screenshot-preview';

interface BrowserNavigatePreviewProps {
  url: string;
  reason?: string;
  title?: string;
  screenshotUrl?: string;
}

export const BrowserNavigatePreview = memo(
  ({ url, reason, title, screenshotUrl }: BrowserNavigatePreviewProps) => (
    <ScreenshotPreview
      title="Navigate to URL"
      icon={<Globe size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
        <div className="flex items-center gap-2">
          <ExternalLink size={14} className="text-blue-400 shrink-0" />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-mono text-blue-200 hover:text-blue-100 underline break-all"
          >
            {url}
          </a>
        </div>
        {title && <div className="mt-2 text-xs text-slate-400">Page title: {title}</div>}
      </div>
    </ScreenshotPreview>
  )
);
BrowserNavigatePreview.displayName = 'BrowserNavigatePreview';

interface BrowserClickPreviewProps {
  reason?: string;
  x?: number;
  y?: number;
  selector?: string;
  screenshotUrl?: string;
}

export const BrowserClickPreview = memo(
  ({ reason, x, y, selector, screenshotUrl }: BrowserClickPreviewProps) => (
    <ScreenshotPreview
      title="Click Element"
      icon={<MousePointer size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {x !== undefined && y !== undefined && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Coordinates:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
              ({x}, {y})
            </code>
          </div>
        )}
        {selector && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Selector:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs truncate max-w-[300px]">
              {selector}
            </code>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  )
);
BrowserClickPreview.displayName = 'BrowserClickPreview';

interface BrowserTypePreviewProps {
  text: string;
  reason?: string;
  selector?: string;
  screenshotUrl?: string;
}

export const BrowserTypePreview = memo(
  ({ text, reason, selector, screenshotUrl }: BrowserTypePreviewProps) => (
    <ScreenshotPreview
      title="Type Text"
      icon={<Type size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {selector && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Target:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs truncate max-w-[300px]">
              {selector}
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
BrowserTypePreview.displayName = 'BrowserTypePreview';

interface BrowserScrollPreviewProps {
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

export const BrowserScrollPreview = memo(
  ({ reason, direction, amount, screenshotUrl }: BrowserScrollPreviewProps) => (
    <ScreenshotPreview
      title="Scroll Page"
      icon={<Scroll size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      {(direction || amount !== undefined) && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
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
      )}
    </ScreenshotPreview>
  )
);
BrowserScrollPreview.displayName = 'BrowserScrollPreview';

interface BrowserJavaScriptPreviewProps {
  code: string;
  reason?: string;
  result?: string;
  error?: string;
}

export const BrowserJavaScriptPreview = memo(
  ({ code, reason, result, error }: BrowserJavaScriptPreviewProps) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-amber-300">
        <Code size={16} />
        <span className="font-medium">Execute JavaScript</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 overflow-hidden">
        <div className="px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
          <span className="text-xs text-slate-400 uppercase tracking-wide">Script</span>
        </div>
        <CodePreview
          value={code}
          language="javascript"
          showLineNumbers
          textSize="xs"
          className="max-h-[300px]"
        />
      </div>
      {error && (
        <div className="rounded-lg border border-rose-500/40 overflow-hidden">
          <div className="px-3 py-2 bg-rose-500/20 border-b border-rose-500/40">
            <span className="text-xs text-rose-300 uppercase tracking-wide">Std Error</span>
          </div>
          <CodePreview
            value={error}
            language="javascript"
            textSize="xs"
            className="max-h-[200px]"
          />
        </div>
      )}
      {result && (
        <div className="rounded-lg border border-emerald-500/40 overflow-hidden">
          <div className="px-3 py-2 bg-emerald-500/20 border-b border-emerald-500/40">
            <span className="text-xs text-emerald-300 uppercase tracking-wide">Result</span>
          </div>
          <CodePreview value={result} language="json" textSize="xs" className="max-h-[200px]" />
        </div>
      )}
    </div>
  )
);
BrowserJavaScriptPreview.displayName = 'BrowserJavaScriptPreview';

interface BrowserSnapshotPreviewProps {
  reason?: string;
  url?: string;
  title?: string;
  screenshotUrl?: string;
}

export const BrowserSnapshotPreview = memo(
  ({ reason, url, title, screenshotUrl }: BrowserSnapshotPreviewProps) => (
    <ScreenshotPreview
      title="Browser Snapshot"
      icon={<Camera size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      {(url || title) && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {url && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">URL:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-blue-300 font-mono text-xs truncate max-w-[400px]">
                {url}
              </code>
            </div>
          )}
          {title && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Title:</span>
              <span className="text-slate-300 truncate max-w-[400px]">{title}</span>
            </div>
          )}
        </div>
      )}
    </ScreenshotPreview>
  )
);
BrowserSnapshotPreview.displayName = 'BrowserSnapshotPreview';
