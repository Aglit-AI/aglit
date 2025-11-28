import { memo, useMemo } from 'react';

import { ToolExecutionRecord } from '@aglit-ai/types';
import { ToolId } from '@aglit-ai/types';
import {
  AppWindow,
  Camera,
  Code,
  ExternalLink,
  Eye,
  FileEdit,
  FilePlus,
  FileText,
  Globe,
  Monitor,
  MousePointer,
  Move,
  Play,
  Scroll,
  Square,
  Terminal,
  Trash2,
  Type,
} from 'lucide-react';

import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import { CodePreview } from './live-stream/CodePreview';
import { SplitDiffPreview } from './live-stream/SplitDiffPreview';

interface FormattedToolRequestAndResponseProps {
  execution: ToolExecutionRecord;
  showResponse?: boolean;
}

// Helper to extract the language from a file path
const getLanguageFromPath = (filePath: string | null | undefined): string | null => {
  if (!filePath) return null;
  const ext = filePath.split('.').pop()?.toLowerCase();
  if (!ext) return null;

  const extMap: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    json: 'json',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    rs: 'rust',
    java: 'java',
    swift: 'swift',
    cs: 'csharp',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    html: 'html',
    css: 'css',
    scss: 'scss',
    sql: 'sql',
    xml: 'xml',
    toml: 'toml',
    ini: 'ini',
    env: 'bash',
    dockerfile: 'dockerfile',
  };

  return extMap[ext] ?? null;
};

// Helper to get shortened file path for display
const shortenPath = (filePath: string | null | undefined): string => {
  if (!filePath) return 'Unknown file';
  const parts = filePath.split('/');
  if (parts.length <= 3) return filePath;
  return `.../${parts.slice(-3).join('/')}`;
};

// Helper to resolve tool ID from execution record
const resolveToolId = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId.trim()
      : '';
  const rawName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  return resolvedId || rawName;
};

// =========================================
// File Tool Preview Components
// =========================================

interface FileWritePreviewProps {
  filePath: string;
  content: string;
  language: string | null;
}

const FileWritePreview = memo(({ filePath, content, language }: FileWritePreviewProps) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <FilePlus size={16} />
        <span className="font-medium">Creating file</span>
      </div>
      <div className="rounded-lg border border-slate-700/60 overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
          <FileText size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300" title={filePath}>
            {shortenPath(filePath)}
          </span>
        </div>
        <CodePreview
          value={content}
          language={language}
          showLineNumbers
          textSize="xs"
          className="max-h-[400px]"
        />
      </div>
    </div>
  );
});
FileWritePreview.displayName = 'FileWritePreview';

interface FileUpdatePreviewProps {
  filePath: string;
  oldContent?: string;
  newContent?: string;
  diff?: string;
  language: string | null;
}

const FileUpdatePreview = memo(
  ({ filePath, oldContent, newContent, diff, language }: FileUpdatePreviewProps) => {
    // If we have a diff, show split diff view
    if (diff) {
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-amber-300">
            <FileEdit size={16} />
            <span className="font-medium">Editing file</span>
          </div>
          <div className="rounded-lg border border-slate-700/60 overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
              <FileText size={14} className="text-slate-400" />
              <span className="text-xs font-mono text-slate-300" title={filePath}>
                {shortenPath(filePath)}
              </span>
            </div>
            <SplitDiffPreview diffText={diff} className="rounded-none border-0" />
          </div>
        </div>
      );
    }

    // If we have old and new content, create inline diff display
    if (oldContent !== undefined && newContent !== undefined) {
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-amber-300">
            <FileEdit size={16} />
            <span className="font-medium">Editing file</span>
          </div>
          <div className="rounded-lg border border-slate-700/60 overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
              <FileText size={14} className="text-slate-400" />
              <span className="text-xs font-mono text-slate-300" title={filePath}>
                {shortenPath(filePath)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-px bg-slate-800">
              <div>
                <div className="px-2 py-1 bg-rose-500/20 text-rose-300 text-[10px] uppercase tracking-wide font-semibold">
                  Before
                </div>
                <CodePreview
                  value={oldContent}
                  language={language}
                  showLineNumbers
                  textSize="xs"
                  className="max-h-[300px]"
                />
              </div>
              <div>
                <div className="px-2 py-1 bg-emerald-500/20 text-emerald-300 text-[10px] uppercase tracking-wide font-semibold">
                  After
                </div>
                <CodePreview
                  value={newContent}
                  language={language}
                  showLineNumbers
                  textSize="xs"
                  className="max-h-[300px]"
                />
              </div>
            </div>
          </div>
        </div>
      );
    }

    // Fallback: just show the new content
    if (newContent) {
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-amber-300">
            <FileEdit size={16} />
            <span className="font-medium">Editing file</span>
          </div>
          <div className="rounded-lg border border-slate-700/60 overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
              <FileText size={14} className="text-slate-400" />
              <span className="text-xs font-mono text-slate-300" title={filePath}>
                {shortenPath(filePath)}
              </span>
            </div>
            <CodePreview
              value={newContent}
              language={language}
              showLineNumbers
              textSize="xs"
              className="max-h-[400px]"
            />
          </div>
        </div>
      );
    }

    return null;
  }
);
FileUpdatePreview.displayName = 'FileUpdatePreview';

interface FileDeletePreviewProps {
  filePath: string;
}

const FileDeletePreview = memo(({ filePath }: FileDeletePreviewProps) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-rose-300">
        <Trash2 size={16} />
        <span className="font-medium">Deleting file</span>
      </div>
      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3">
        <div className="flex items-center gap-2">
          <FileText size={14} className="text-rose-400" />
          <span className="text-sm font-mono text-rose-200" title={filePath}>
            {filePath}
          </span>
        </div>
      </div>
    </div>
  );
});
FileDeletePreview.displayName = 'FileDeletePreview';

interface FileViewPreviewProps {
  filePath: string;
  content?: string;
  language: string | null;
}

const FileViewPreview = memo(({ filePath, content, language }: FileViewPreviewProps) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sky-300">
        <Eye size={16} />
        <span className="font-medium">Reading file</span>
      </div>
      <div className="rounded-lg border border-slate-700/60 overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
          <FileText size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300" title={filePath}>
            {shortenPath(filePath)}
          </span>
        </div>
        {content ? (
          <CodePreview
            value={content}
            language={language}
            showLineNumbers
            textSize="xs"
            className="max-h-[400px]"
          />
        ) : (
          <div className="px-4 py-3 text-sm text-slate-400 italic">
            Content will be shown after execution
          </div>
        )}
      </div>
    </div>
  );
});
FileViewPreview.displayName = 'FileViewPreview';

// =========================================
// Terminal Tool Preview Components
// =========================================

interface TerminalCommandPreviewProps {
  command?: string;
  reason?: string;
  output?: string;
  terminalId?: string;
}

const TerminalCommandPreview = memo(({ command, output }: TerminalCommandPreviewProps) => {
  return (
    <div className="space-y-3">
      {command && (
        <CodePreview value={command} language="bash" textSize="sm" className="max-h-[300px]" />
      )}
      {output && (
        <div className="rounded-lg border border-slate-700/60 overflow-hidden">
          <div className="px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
            <span className="text-xs text-slate-400 uppercase tracking-wide">Output</span>
          </div>
          <CodePreview value={output} language="bash" textSize="xs" className="max-h-[300px]" />
        </div>
      )}
    </div>
  );
});
TerminalCommandPreview.displayName = 'TerminalCommandPreview';

interface TerminalOpenPreviewProps {
  reason?: string;
  workingDirectory?: string;
  shell?: string;
}

const TerminalOpenPreview = memo(
  ({ reason, workingDirectory, shell }: TerminalOpenPreviewProps) => {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-emerald-300">
          <Play size={16} />
          <span className="font-medium">Opening Terminal</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {workingDirectory && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Directory:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {workingDirectory}
              </code>
            </div>
          )}
          {shell && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Shell:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {shell}
              </code>
            </div>
          )}
        </div>
      </div>
    );
  }
);
TerminalOpenPreview.displayName = 'TerminalOpenPreview';

interface TerminalSnapshotPreviewProps {
  reason?: string;
  commandCount?: number;
  terminalId?: string;
}

const TerminalSnapshotPreview = memo(
  ({ reason, commandCount, terminalId }: TerminalSnapshotPreviewProps) => {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-violet-300">
          <Camera size={16} />
          <span className="font-medium">Terminal Snapshot</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {terminalId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Terminal:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {terminalId}
              </code>
            </div>
          )}
          {commandCount !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Commands captured:</span>
              <span className="text-slate-300">{commandCount}</span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';

// =========================================
// Browser Tool Preview Components
// =========================================

interface ScreenshotPreviewProps {
  screenshotUrl?: string;
  title: string;
  icon: React.ReactNode;
  description?: string;
  reason?: string;
  children?: React.ReactNode;
}

const ScreenshotPreview = memo(
  ({ screenshotUrl, title, icon, description, reason, children }: ScreenshotPreviewProps) => {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-blue-300">
          {icon}
          <span className="font-medium">{title}</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        {description && <div className="text-sm text-slate-300">{description}</div>}
        {screenshotUrl && (
          <div className="rounded-lg border border-slate-700/60 overflow-hidden bg-slate-950">
            <img
              src={screenshotUrl}
              alt={title}
              className="w-full h-auto max-h-[400px] object-contain"
              onError={e => {
                (e.target as HTMLImageElement).style.display = 'none';
              }}
            />
          </div>
        )}
        {children}
      </div>
    );
  }
);
ScreenshotPreview.displayName = 'ScreenshotPreview';

interface BrowserNavigatePreviewProps {
  url: string;
  reason?: string;
  title?: string;
  screenshotUrl?: string;
}

const BrowserNavigatePreview = memo(
  ({ url, reason, title, screenshotUrl }: BrowserNavigatePreviewProps) => {
    return (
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
    );
  }
);
BrowserNavigatePreview.displayName = 'BrowserNavigatePreview';

interface BrowserClickPreviewProps {
  reason?: string;
  x?: number;
  y?: number;
  selector?: string;
  screenshotUrl?: string;
}

const BrowserClickPreview = memo(
  ({ reason, x, y, selector, screenshotUrl }: BrowserClickPreviewProps) => {
    return (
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
    );
  }
);
BrowserClickPreview.displayName = 'BrowserClickPreview';

interface BrowserTypePreviewProps {
  text: string;
  reason?: string;
  selector?: string;
  screenshotUrl?: string;
}

const BrowserTypePreview = memo(
  ({ text, reason, selector, screenshotUrl }: BrowserTypePreviewProps) => {
    return (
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
    );
  }
);
BrowserTypePreview.displayName = 'BrowserTypePreview';

interface BrowserScrollPreviewProps {
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

const BrowserScrollPreview = memo(
  ({ reason, direction, amount, screenshotUrl }: BrowserScrollPreviewProps) => {
    return (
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
    );
  }
);
BrowserScrollPreview.displayName = 'BrowserScrollPreview';

interface BrowserJavaScriptPreviewProps {
  code: string;
  reason?: string;
  result?: string;
  error?: string;
}

const BrowserJavaScriptPreview = memo(
  ({ code, reason, result, error }: BrowserJavaScriptPreviewProps) => {
    return (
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
    );
  }
);
BrowserJavaScriptPreview.displayName = 'BrowserJavaScriptPreview';

interface BrowserSnapshotPreviewProps {
  reason?: string;
  url?: string;
  title?: string;
  screenshotUrl?: string;
}

const BrowserSnapshotPreview = memo(
  ({ reason, url, title, screenshotUrl }: BrowserSnapshotPreviewProps) => {
    return (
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
    );
  }
);
BrowserSnapshotPreview.displayName = 'BrowserSnapshotPreview';

// =========================================
// Desktop Tool Preview Components
// =========================================

interface DesktopViewPreviewProps {
  reason?: string;
  screenshotUrl?: string;
  displayId?: number;
}

const DesktopViewPreview = memo(({ reason, screenshotUrl, displayId }: DesktopViewPreviewProps) => {
  return (
    <ScreenshotPreview
      title={displayId !== undefined ? `Desktop View (Display ${displayId})` : 'Desktop View'}
      icon={<Monitor size={16} />}
      reason={reason}
      screenshotUrl={screenshotUrl}
    />
  );
});
DesktopViewPreview.displayName = 'DesktopViewPreview';

interface DesktopClickPreviewProps {
  reason?: string;
  x: number;
  y: number;
  clickType?: string;
  screenshotUrl?: string;
}

const DesktopClickPreview = memo(
  ({ reason, x, y, clickType, screenshotUrl }: DesktopClickPreviewProps) => {
    return (
      <ScreenshotPreview
        title="Desktop Click"
        icon={<MousePointer size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Coordinates:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
              ({x}, {y})
            </code>
          </div>
          {clickType && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Click type:</span>
              <span className="text-slate-300 capitalize">{clickType}</span>
            </div>
          )}
        </div>
      </ScreenshotPreview>
    );
  }
);
DesktopClickPreview.displayName = 'DesktopClickPreview';

interface DesktopScrollPreviewProps {
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

const DesktopScrollPreview = memo(
  ({ reason, direction, amount, screenshotUrl }: DesktopScrollPreviewProps) => {
    return (
      <ScreenshotPreview
        title="Desktop Scroll"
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
    );
  }
);
DesktopScrollPreview.displayName = 'DesktopScrollPreview';

interface DesktopDragPreviewProps {
  reason?: string;
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  screenshotUrl?: string;
}

const DesktopDragPreview = memo(
  ({ reason, startX, startY, endX, endY, screenshotUrl }: DesktopDragPreviewProps) => {
    return (
      <ScreenshotPreview
        title="Desktop Drag"
        icon={<Move size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {startX !== undefined && startY !== undefined && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">From:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
                ({startX}, {startY})
              </code>
            </div>
            {endX !== undefined && endY !== undefined && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">To:</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-xs">
                  ({endX}, {endY})
                </code>
              </div>
            )}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
DesktopDragPreview.displayName = 'DesktopDragPreview';

// =========================================
// App Tool Preview Components
// =========================================

interface AppViewPreviewProps {
  bundleId: string;
  appName?: string;
  reason?: string;
  screenshotUrl?: string;
  windowTitle?: string;
}

const AppViewPreview = memo(
  ({ bundleId, appName, reason, screenshotUrl, windowTitle }: AppViewPreviewProps) => {
    return (
      <ScreenshotPreview
        title={appName ? `View App: ${appName}` : 'View App'}
        icon={<AppWindow size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Bundle ID:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {bundleId}
            </code>
          </div>
          {windowTitle && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Window:</span>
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
  bundleId?: string;
  appName?: string;
  reason?: string;
  x?: number;
  y?: number;
  screenshotUrl?: string;
}

const AppClickPreview = memo(
  ({ bundleId, appName, reason, x, y, screenshotUrl }: AppClickPreviewProps) => {
    return (
      <ScreenshotPreview
        title={appName ? `Click in ${appName}` : 'App Click'}
        icon={<MousePointer size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {bundleId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">App:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {bundleId}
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
    );
  }
);
AppClickPreview.displayName = 'AppClickPreview';

interface AppTypePreviewProps {
  bundleId?: string;
  appName?: string;
  text: string;
  reason?: string;
  screenshotUrl?: string;
}

const AppTypePreview = memo(
  ({ bundleId, appName, text, reason, screenshotUrl }: AppTypePreviewProps) => {
    return (
      <ScreenshotPreview
        title={appName ? `Type in ${appName}` : 'App Type'}
        icon={<Type size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {bundleId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">App:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {bundleId}
              </code>
            </div>
          )}
          <div className="rounded bg-purple-500/20 border border-purple-500/40 px-3 py-2">
            <span className="text-sm text-purple-200 font-mono">{text}</span>
          </div>
        </div>
      </ScreenshotPreview>
    );
  }
);
AppTypePreview.displayName = 'AppTypePreview';

// =========================================
// Helper to extract screenshot URL from result
// =========================================

const extractScreenshotUrl = (
  result: unknown,
  metadata?: Record<string, unknown>
): string | undefined => {
  // Try metadata first
  if (metadata) {
    const candidates = [
      metadata.screenshotPath,
      metadata.latestScreenshot,
      metadata.sessionAssetUri,
      metadata.thumbnailPath,
      (metadata._meta as Record<string, unknown>)?.screenshotPath,
      (metadata._meta as Record<string, unknown>)?.sessionAssetUri,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        if (resolved) return resolved;
      }
    }
  }

  // Try result object
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    const meta = r._meta as Record<string, unknown> | undefined;

    // Check displays array for desktop tools
    if (Array.isArray(meta?.displays)) {
      const firstDisplay = meta.displays[0] as Record<string, unknown> | undefined;
      const screenshot = firstDisplay?.screenshot as Record<string, unknown> | undefined;
      if (screenshot?.screenshotPath) {
        const resolved = resolveSessionAssetSrc([screenshot.screenshotPath as string]);
        if (resolved) return resolved;
      }
    }

    // Check common paths
    const resultCandidates = [
      meta?.screenshotPath,
      meta?.sessionAssetUri,
      r.screenshotPath,
      r.sessionAssetUri,
      r.screenshot,
      (r.metadata as Record<string, unknown>)?.screenshotPath,
    ];

    for (const candidate of resultCandidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        if (resolved) return resolved;
      }
    }
  }

  return undefined;
};

// =========================================
// Tool IDs that have formatted views
// =========================================

const TOOLS_WITH_FORMATTED_VIEW = new Set<string>([
  // File tools
  'p1_file_write',
  'p1_file_update',
  'p1_file_delete',
  'p1_file_view',
  // Terminal tools
  'p1_terminal_open_terminal',
  'p1_terminal_terminal_type',
  'p1_terminal_terminal_snapshot',
  'p1_terminal_view_terminal',
  'p1_terminal_close_terminal',
  // Browser tools
  'p1_browser_navigate',
  'p1_browser_open_tab',
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_scroll',
  'p1_browser_execute_javascript',
  'p1_browser_snapshot',
  'p1_browser_view',
  // Desktop tools
  'p1_desktop_view',
  'p1_desktop_click',
  'p1_desktop_scroll',
  'p1_desktop_drag',
  'p1_desktop_move_cursor',
  // App tools
  'p1_app_view',
  'p1_app_screenshot',
  'p1_app_click',
  'p1_app_type',
  'p1_app_scroll',
]);

/**
 * Check if a tool execution has a formatted view available.
 * Use this to conditionally show the Formatted tab.
 */
export const hasFormattedView = (execution: ToolExecutionRecord): boolean => {
  const toolId = resolveToolId(execution);
  return TOOLS_WITH_FORMATTED_VIEW.has(toolId);
};

// =========================================
// Main Component with Exhaustive Switch
// =========================================

function FormattedToolRequestAndResponseComponent({
  execution,
  showResponse = true,
}: FormattedToolRequestAndResponseProps): React.ReactElement | null {
  const toolId = resolveToolId(execution) as ToolId;
  const args = execution.arguments || {};
  const result = execution.result;

  // Extract common file-related arguments
  const filePath = args.file_path || args.filePath || args.path || args.file;
  const content = args.content || args.text || args.data;
  const oldContent = args.old_content || args.oldContent || args.old_string || args.oldString;
  const newContent =
    args.new_content || args.newContent || args.new_string || args.newString || content;
  const diff = args.diff || args.patch;

  // Get language from file path
  const language = getLanguageFromPath(filePath);

  // Extract result content for file view
  const resultContent = useMemo(() => {
    if (!result) return null;
    if (typeof result === 'string') return result;
    if (typeof result === 'object') {
      const r = result as Record<string, unknown>;
      if ('content' in r) return r.content as string;
      if ('output' in r) return r.output as string;
      if ('text' in r) return r.text as string;
      if ('data' in r) return r.data as string;
    }
    return null;
  }, [result]);

  // Exhaustive switch on ToolId
  switch (toolId) {
    // =========================================
    // File Tools
    // =========================================
    case 'p1_file_write': {
      if (!filePath) return null;
      return <FileWritePreview filePath={filePath} content={content || ''} language={language} />;
    }

    case 'p1_file_update': {
      if (!filePath) return null;
      return (
        <FileUpdatePreview
          filePath={filePath}
          oldContent={oldContent}
          newContent={newContent}
          diff={diff}
          language={language}
        />
      );
    }

    case 'p1_file_delete': {
      if (!filePath) return null;
      return <FileDeletePreview filePath={filePath} />;
    }

    case 'p1_file_view': {
      if (!filePath) return null;
      return (
        <FileViewPreview
          filePath={filePath}
          content={showResponse ? (resultContent ?? undefined) : undefined}
          language={language}
        />
      );
    }

    // =========================================
    // Agent Builder Tools
    // =========================================
    case 'p1_agent_builder_clear_evaluation':
    case 'p1_agent_builder_create_agent':
    case 'p1_agent_builder_create_app_tool':
    case 'p1_agent_builder_create_browser_tool':
    case 'p1_agent_builder_create_shell_script_tool':
    case 'p1_agent_builder_create_tool':
    case 'p1_agent_builder_execute_tool':
    case 'p1_agent_builder_get_agent':
    case 'p1_agent_builder_get_evaluation':
    case 'p1_agent_builder_get_tool_details':
    case 'p1_agent_builder_list_agents':
    case 'p1_agent_builder_list_app_tools':
    case 'p1_agent_builder_list_browser_tools':
    case 'p1_agent_builder_list_shell_script_tools':
    case 'p1_agent_builder_list_tool_names':
    case 'p1_agent_builder_search_mcp_servers':
    case 'p1_agent_builder_submit_evaluation':
    case 'p1_agent_builder_test_agent':
    case 'p1_agent_builder_test_tool':
    case 'p1_agent_builder_update_agent':
    case 'p1_agent_builder_update_app_tool':
    case 'p1_agent_builder_update_browser_tool':
    case 'p1_agent_builder_update_shell_script_tool':
    case 'p1_agent_builder_update_tool':
    case 'p1_agent_builder_view_session':
      return null;

    // =========================================
    // App Tools
    // =========================================
    case 'p1_app_view':
    case 'p1_app_screenshot': {
      const bundleId = args.bundleId || args.bundle_id;
      if (!bundleId) return null;
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      const appName = (execution.metadata?._meta as Record<string, unknown>)?.appName as
        | string
        | undefined;
      const windowTitle = (execution.metadata?._meta as Record<string, unknown>)?.windowTitle as
        | string
        | undefined;
      return (
        <AppViewPreview
          bundleId={bundleId}
          appName={appName}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
          windowTitle={windowTitle}
        />
      );
    }

    case 'p1_app_click': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      const appName = (execution.metadata?._meta as Record<string, unknown>)?.appName as
        | string
        | undefined;
      return (
        <AppClickPreview
          bundleId={args.bundleId || args.bundle_id}
          appName={appName}
          reason={args.reason}
          x={args.x}
          y={args.y}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_app_type': {
      const text = args.text || args.input || '';
      if (!text) return null;
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      const appName = (execution.metadata?._meta as Record<string, unknown>)?.appName as
        | string
        | undefined;
      return (
        <AppTypePreview
          bundleId={args.bundleId || args.bundle_id}
          appName={appName}
          text={text}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_app_scroll': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <ScreenshotPreview
          title="App Scroll"
          icon={<Scroll size={16} />}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
        >
          {(args.direction || args.amount !== undefined) && (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
              {args.direction && (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-slate-500">Direction:</span>
                  <span className="text-slate-300 capitalize">{args.direction}</span>
                </div>
              )}
              {args.amount !== undefined && (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-slate-500">Amount:</span>
                  <span className="text-slate-300">{args.amount}px</span>
                </div>
              )}
            </div>
          )}
        </ScreenshotPreview>
      );
    }

    case 'p1_app_accessibility_tree':
    case 'p1_app_close':
    case 'p1_app_enter':
    case 'p1_app_menu_structure':
    case 'p1_app_open':
    case 'p1_app_select_menu':
    case 'p1_app_set_bounds':
    case 'p1_app_start_recording':
    case 'p1_app_stop_recording':
      return null;

    // =========================================
    // Apple Tools
    // =========================================
    case 'p1_apple_complete_reminder':
    case 'p1_apple_contacts':
    case 'p1_apple_create_calendar_event':
    case 'p1_apple_create_contact':
    case 'p1_apple_create_note':
    case 'p1_apple_create_reminder':
    case 'p1_apple_create_reminder_list':
    case 'p1_apple_delete_calendar_event':
    case 'p1_apple_delete_note':
    case 'p1_apple_delete_reminder':
    case 'p1_apple_execute_applescript':
    case 'p1_apple_export_calendars':
    case 'p1_apple_get_contacts_database':
    case 'p1_apple_get_directions':
    case 'p1_apple_get_my_number':
    case 'p1_apple_list_calendars':
    case 'p1_apple_list_mailboxes':
    case 'p1_apple_list_messages':
    case 'p1_apple_list_note_folders':
    case 'p1_apple_list_notes':
    case 'p1_apple_list_reminder_lists':
    case 'p1_apple_list_reminders':
    case 'p1_apple_list_upcoming_events':
    case 'p1_apple_make_call':
    case 'p1_apple_maps':
    case 'p1_apple_notes':
    case 'p1_apple_open_location':
    case 'p1_apple_phone_list_calls':
    case 'p1_apple_photos':
    case 'p1_apple_read_inbox':
    case 'p1_apple_read_message':
    case 'p1_apple_read_note':
    case 'p1_apple_reminders':
    case 'p1_apple_search_maps':
    case 'p1_apple_search_messages':
    case 'p1_apple_search_nearby':
    case 'p1_apple_search_notes':
    case 'p1_apple_search_reminders':
    case 'p1_apple_send_email':
    case 'p1_apple_send_message':
    case 'p1_apple_update_note':
      return null;

    // =========================================
    // Asset Tools
    // =========================================
    case 'p1_asset_annotate_asset':
    case 'p1_asset_cite_from_asset':
      return null;

    // =========================================
    // Browser Builder Tools
    // =========================================
    case 'p1_browser_builder_create_browser_profile':
    case 'p1_browser_builder_get_browser_profile':
    case 'p1_browser_builder_update_browser_profile':
      return null;

    // =========================================
    // Browser Tools
    // =========================================
    case 'p1_browser_navigate':
    case 'p1_browser_open_tab': {
      const url = args.url || '';
      if (!url) return null;
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      const resultObj = result as Record<string, unknown> | undefined;
      const metadata = resultObj?.metadata as Record<string, unknown> | undefined;
      const pageTitle = metadata?.title as string | undefined;
      return (
        <BrowserNavigatePreview
          url={url}
          reason={args.reason}
          title={pageTitle}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_click': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <BrowserClickPreview
          reason={args.reason}
          x={args.x}
          y={args.y}
          selector={args.selector || args.css_selector}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_type': {
      const text = args.text || args.input || '';
      if (!text) return null;
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <BrowserTypePreview
          text={text}
          reason={args.reason}
          selector={args.selector || args.css_selector}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_scroll': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <BrowserScrollPreview
          reason={args.reason}
          direction={args.direction}
          amount={args.amount || args.pixels}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_execute_javascript': {
      const code = args.script || args.code || args.javascript || '';
      if (!code) return null;

      let resultText: string | undefined;
      let errorText: string | undefined;

      if (showResponse && result) {
        const resultObj = result as Record<string, unknown> | undefined;
        // Check for error
        if (resultObj?.error) {
          errorText =
            typeof resultObj.error === 'string'
              ? resultObj.error
              : JSON.stringify(resultObj.error, null, 2);
        }
        if (resultObj?.stderr) {
          errorText =
            typeof resultObj.stderr === 'string'
              ? resultObj.stderr
              : JSON.stringify(resultObj.stderr, null, 2);
        }
        // Get result
        if (typeof result === 'string') {
          resultText = result;
        } else if (typeof resultObj?.result === 'string') {
          resultText = resultObj.result;
        } else if (resultObj?.result !== undefined) {
          resultText = JSON.stringify(resultObj.result, null, 2);
        } else if (!errorText) {
          resultText = JSON.stringify(result, null, 2);
        }
      }

      return (
        <BrowserJavaScriptPreview
          code={code}
          reason={args.reason}
          result={resultText}
          error={errorText}
        />
      );
    }

    case 'p1_browser_snapshot':
    case 'p1_browser_view': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      const resultObj = result as Record<string, unknown> | undefined;
      const meta = resultObj?._meta as Record<string, unknown> | undefined;
      const snapshot = meta?.snapshot as Record<string, unknown> | undefined;
      const pageInfo = snapshot?.page as Record<string, unknown> | undefined;
      return (
        <BrowserSnapshotPreview
          reason={args.reason}
          url={pageInfo?.url as string | undefined}
          title={pageInfo?.title as string | undefined}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_close_browser':
    case 'p1_browser_close_tab':
    case 'p1_browser_download_file':
    case 'p1_browser_electron_logs':
    case 'p1_browser_focus_browser':
    case 'p1_browser_input_login':
    case 'p1_browser_list_tabs':
    case 'p1_browser_move_pointer':
    case 'p1_browser_open_electron':
    case 'p1_browser_set_input_files':
    case 'p1_browser_start_capture':
    case 'p1_browser_start_recording':
    case 'p1_browser_stop_capture':
    case 'p1_browser_stop_recording':
    case 'p1_browser_switch_tab':
    case 'p1_browser_view_logs':
      return null;

    // =========================================
    // Chat Builder Tools
    // =========================================
    case 'p1_chat_builder_get_chat_config':
    case 'p1_chat_builder_update_chat_config':
      return null;

    // =========================================
    // Container Builder Tools
    // =========================================
    case 'p1_container_builder_create_container_profile':
    case 'p1_container_builder_get_container_profile':
    case 'p1_container_builder_update_container_profile':
      return null;

    // =========================================
    // Desktop Tools
    // =========================================
    case 'p1_desktop_view': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <DesktopViewPreview
          reason={args.reason}
          screenshotUrl={screenshotUrl}
          displayId={args.displayId || args.display_id}
        />
      );
    }

    case 'p1_desktop_click': {
      const x = args.x;
      const y = args.y;
      if (x === undefined || y === undefined) return null;
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <DesktopClickPreview
          reason={args.reason}
          x={x}
          y={y}
          clickType={args.clickType || args.click_type}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_scroll': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <DesktopScrollPreview
          reason={args.reason}
          direction={args.direction}
          amount={args.amount || args.pixels}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_drag': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <DesktopDragPreview
          reason={args.reason}
          startX={args.startX || args.start_x || args.fromX || args.from_x}
          startY={args.startY || args.start_y || args.fromY || args.from_y}
          endX={args.endX || args.end_x || args.toX || args.to_x}
          endY={args.endY || args.end_y || args.toY || args.to_y}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_move_cursor': {
      const screenshotUrl = showResponse
        ? extractScreenshotUrl(result, execution.metadata)
        : undefined;
      return (
        <ScreenshotPreview
          title="Move Cursor"
          icon={<Move size={16} />}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
        >
          {args.x !== undefined && args.y !== undefined && (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">Target:</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
                  ({args.x}, {args.y})
                </code>
              </div>
            </div>
          )}
        </ScreenshotPreview>
      );
    }

    case 'p1_desktop_get_cursor_position':
    case 'p1_desktop_get_displays':
    case 'p1_desktop_install_app':
    case 'p1_desktop_list_applications':
    case 'p1_desktop_list_open_applications':
    case 'p1_desktop_start_recording':
    case 'p1_desktop_stop_recording':
      return null;

    // =========================================
    // GitHub Tools
    // =========================================
    case 'p1_github_github_create_pr_with_media':
    case 'p1_github_github_operations':
      return null;

    // =========================================
    // Google Tools
    // =========================================
    case 'p1_google_gmail_list_messages':
    case 'p1_google_gmail_send_message':
    case 'p1_google_google_drive_list':
    case 'p1_google_google_drive_read_file':
      return null;

    // =========================================
    // Image Tools
    // =========================================
    case 'p1_image_analyze':
      return null;

    // =========================================
    // System Tools
    // =========================================
    case 'p1_system_create_chat':
    case 'p1_system_delete_memory':
    case 'p1_system_integrate_with_mcp':
    case 'p1_system_list_memories':
    case 'p1_system_send_follow_up_chat':
    case 'p1_system_speak':
    case 'p1_system_submit_evaluation':
    case 'p1_system_suggest_follow_up':
    case 'p1_system_update_memory':
    case 'p1_system_view_chat':
    case 'p1_system_view_live_streams':
    case 'p1_system_view_memory':
      return null;

    // =========================================
    // Terminal Tools
    // =========================================
    case 'p1_terminal_open_terminal': {
      const meta = (result as Record<string, unknown>)?._meta as
        | Record<string, unknown>
        | undefined;
      return (
        <TerminalOpenPreview
          reason={args.reason}
          workingDirectory={meta?.workingDirectory as string | undefined}
          shell={meta?.shell as string | undefined}
        />
      );
    }

    case 'p1_terminal_terminal_type': {
      // Get command from args (text_to_be_typed) or from result _meta
      const meta = (result as Record<string, unknown>)?._meta as
        | Record<string, unknown>
        | undefined;
      const command =
        args.text_to_be_typed ||
        args.command ||
        args.input ||
        args.text ||
        (meta?.input as string) ||
        '';

      // Get output from _meta.terminal.lastOutputPreview
      const terminalMeta = meta?.terminal as Record<string, unknown> | undefined;
      const output = showResponse
        ? (terminalMeta?.lastOutputPreview as string | undefined)
        : undefined;

      return <TerminalCommandPreview command={command} output={output} />;
    }

    case 'p1_terminal_terminal_snapshot':
    case 'p1_terminal_view_terminal': {
      const meta = (result as Record<string, unknown>)?._meta as
        | Record<string, unknown>
        | undefined;
      return (
        <TerminalSnapshotPreview
          reason={args.reason || args.description}
          commandCount={meta?.commandCount as number | undefined}
          terminalId={
            args.terminal_id || args.terminalId || (meta?.terminalId as string | undefined)
          }
        />
      );
    }

    case 'p1_terminal_close_terminal': {
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-rose-300">
            <Square size={16} />
            <span className="font-medium">Close Terminal</span>
          </div>
          {args.reason && <div className="text-sm text-slate-400 italic">{args.reason}</div>}
          {(args.terminal_id || args.terminalId) && (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">Terminal:</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                  {args.terminal_id || args.terminalId}
                </code>
              </div>
            </div>
          )}
        </div>
      );
    }

    // Default case for unknown tools, MCP tools, or non-p1 prefixed IDs
    default:
      return null;
  }
}

export const FormattedToolRequestAndResponse = memo(FormattedToolRequestAndResponseComponent);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
