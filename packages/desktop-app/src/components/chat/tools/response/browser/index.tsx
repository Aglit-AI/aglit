// Additional browser response components - inline for efficiency
import { memo } from 'react';

import {
  ArrowRight,
  CheckCircle2,
  FileCheck,
  Cpu,
  Download,
  FileText,
  Layers,
  List,
  Loader2,
  XCircle,
} from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { BrowserNavigateResponse } from './BrowserNavigateResponse';

interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

// p1_browser_navigate_with_network_logs
export const BrowserNavigateWithNetworkLogsResponse = memo(
  ({ args, isError, _meta }: ToolResponseProps) => {
    const url = (_meta?.url as string) || args.url || '';
    const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
    const framePath = afterFrame?.path;
    const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
    return (
      <div className="space-y-3">
        <div
          className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
        >
          {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
          <span className="font-medium">Navigate (with Network Logs)</span>
        </div>
        <div className="text-xs text-slate-500 break-all">{url}</div>
        {screenshotUrl && (
          <div className="rounded-lg overflow-hidden border border-slate-700/60">
            <SecureImage
              src={screenshotUrl}
              alt="Page screenshot"
              className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
              loading="lazy"
            />
          </div>
        )}
      </div>
    );
  }
);
BrowserNavigateWithNetworkLogsResponse.displayName = 'BrowserNavigateWithNetworkLogsResponse';

// p1_browser_execute_javascript
export const BrowserExecuteJavascriptResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ stdout?: string; stderr?: string; result?: unknown }>(
    _meta?.result,
    _meta
  );
  const stdout = result?.stdout || (result?.result !== undefined ? String(result.result) : null);
  const stderr = result?.stderr;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">JavaScript Result</span>
      </div>
      {stdout && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[200px]">
          {stdout}
        </pre>
      )}
      {stderr && (
        <pre className="px-3 py-2 rounded bg-rose-900/30 border border-rose-700/40 text-xs text-rose-300 font-mono overflow-x-auto max-h-[100px]">
          {stderr}
        </pre>
      )}
    </div>
  );
});
BrowserExecuteJavascriptResponse.displayName = 'BrowserExecuteJavascriptResponse';

// p1_browser_list_tabs
export const BrowserListTabsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{
    tabs?: Array<{ title?: string; url?: string; active?: boolean }>;
  }>(_meta?.result, _meta);
  const tabs = result?.tabs || [];
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layers size={16} />}
        <span className="font-medium">
          {tabs.length} Tab{tabs.length !== 1 ? 's' : ''}
        </span>
      </div>
      {tabs.length > 0 && (
        <div className="space-y-1 max-h-[150px] overflow-y-auto">
          {tabs.slice(0, 10).map((tab, i) => (
            <div
              key={i}
              className={`text-xs px-2 py-1 rounded ${tab.active ? 'bg-blue-500/20 text-blue-200' : 'bg-slate-800 text-slate-400'}`}
            >
              {tab.title || tab.url || `Tab ${i}`}
            </div>
          ))}
          {tabs.length > 10 && (
            <div className="text-xs text-slate-500">...and {tabs.length - 10} more</div>
          )}
        </div>
      )}
    </div>
  );
});
BrowserListTabsResponse.displayName = 'BrowserListTabsResponse';

// p1_browser_select_file
export const BrowserSelectFileResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const filePath = (args.filePath || args.fileName) as string | undefined;
  const fileName = (_meta?.fileName as string) || (args.fileName as string) || undefined;
  const fileType = (_meta?.fileType as string) || undefined;
  const summary = fileName || filePath;

  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <FileCheck size={16} />}
        <span className="font-medium">
          {isError ? 'Upload Failed' : 'File Uploaded to Input'}
        </span>
      </div>
      {summary && <div className="text-xs text-slate-400 break-all">{summary}</div>}
      {fileType && <div className="text-xs text-slate-500">{fileType}</div>}
      {!isError && (
        <div className="text-xs text-slate-500">
          Injected via JavaScript (bypasses native picker). Use this to attach files to upload
          inputs.
        </div>
      )}
    </div>
  );
});
BrowserSelectFileResponse.displayName = 'BrowserSelectFileResponse';

// p1_browser_open_tab - reuse BrowserNavigateResponse
export { BrowserNavigateResponse as BrowserOpenTabResponse } from './BrowserNavigateResponse';

// p1_browser_close_tab
export const BrowserCloseTabResponse = memo(({ args, isError }: ToolResponseProps) => {
  const tabIndex = args.tabIndex as number | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">
          Tab Closed {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
    </div>
  );
});
BrowserCloseTabResponse.displayName = 'BrowserCloseTabResponse';

// p1_browser_switch_tab
export const BrowserSwitchTabResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const tabIndex = args.tabIndex as number | undefined;
  const title = _meta?.title as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <ArrowRight size={16} />}
        <span className="font-medium">
          Switched to Tab {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
      {title && <div className="text-xs text-slate-400">{title}</div>}
    </div>
  );
});
BrowserSwitchTabResponse.displayName = 'BrowserSwitchTabResponse';

// p1_browser_list_browsers
export const BrowserListBrowsersResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ browsers?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.browsers) ? result.browsers.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {count} Browser Session{count !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
});
BrowserListBrowsersResponse.displayName = 'BrowserListBrowsersResponse';

// p1_browser_view_logs
export const BrowserViewLogsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ logs?: Array<{ level?: string; text?: string }> }>(
    _meta?.result,
    _meta
  );
  const logs = result?.logs || [];
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <FileText size={16} />}
        <span className="font-medium">
          {logs.length} Log{logs.length !== 1 ? 's' : ''}
        </span>
      </div>
      {logs.length > 0 && (
        <div className="space-y-1 max-h-[150px] overflow-y-auto">
          {logs.slice(0, 20).map((log, i) => (
            <div
              key={i}
              className={`text-xs px-2 py-1 rounded font-mono ${log.level === 'error' ? 'bg-rose-900/30 text-rose-300' : log.level === 'warn' ? 'bg-amber-900/30 text-amber-300' : 'bg-slate-800 text-slate-400'}`}
            >
              {log.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
BrowserViewLogsResponse.displayName = 'BrowserViewLogsResponse';

// p1_browser_open_electron
export const BrowserOpenElectronResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const windowId = _meta?.windowId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-purple-300'}`}>
        {isError ? <XCircle size={16} /> : <Cpu size={16} />}
        <span className="font-medium">Electron App {isError ? 'Failed' : 'Opened'}</span>
      </div>
      {windowId && (
        <div className="text-xs text-slate-500">
          Window: <code className="text-amber-300">{windowId}</code>
        </div>
      )}
    </div>
  );
});
BrowserOpenElectronResponse.displayName = 'BrowserOpenElectronResponse';

// p1_browser_electron_logs
export const BrowserElectronLogsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ logs?: string[] }>(_meta?.result, _meta);
  const logs = result?.logs || [];
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-purple-300'}`}>
        {isError ? <XCircle size={16} /> : <FileText size={16} />}
        <span className="font-medium">Electron Logs ({logs.length})</span>
      </div>
      {logs.length > 0 && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[150px]">
          {logs.slice(0, 20).join('\n')}
        </pre>
      )}
    </div>
  );
});
BrowserElectronLogsResponse.displayName = 'BrowserElectronLogsResponse';

// p1_browser_download_file
export const BrowserDownloadFileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const fileName = _meta?.fileName as string | undefined;
  const filePath = _meta?.filePath as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Download size={16} />}
        <span className="font-medium">{isError ? 'Download Failed' : 'Download Started'}</span>
      </div>
      {fileName && <div className="text-xs text-slate-400">File: {fileName}</div>}
      {filePath && <div className="text-xs text-slate-500 break-all">{filePath}</div>}
    </div>
  );
});
BrowserDownloadFileResponse.displayName = 'BrowserDownloadFileResponse';

// p1_browser_check_download_progress
export const BrowserCheckDownloadProgressResponse = memo(
  ({ isError, _meta }: ToolResponseProps) => {
    const status = _meta?.status as string | undefined;
    const progress = _meta?.progress as number | undefined;
    const fileName = _meta?.fileName as string | undefined;
    const isComplete = status === 'completed';
    const isRunning = status === 'running';
    return (
      <div className="space-y-2">
        <div
          className={`flex items-center gap-2 ${isError ? 'text-rose-300' : isComplete ? 'text-emerald-300' : 'text-blue-300'}`}
        >
          {isError ? (
            <XCircle size={16} />
          ) : isRunning ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <CheckCircle2 size={16} />
          )}
          <span className="font-medium">
            {isError
              ? 'Download Error'
              : isComplete
                ? 'Download Complete'
                : `Downloading${progress ? ` (${Math.round(progress)}%)` : ''}`}
          </span>
        </div>
        {fileName && <div className="text-xs text-slate-400">{fileName}</div>}
        {isRunning && progress !== undefined && (
          <div className="w-full h-2 bg-slate-700 rounded-full overflow-hidden">
            <div className="h-full bg-blue-500 transition-all" style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>
    );
  }
);
BrowserCheckDownloadProgressResponse.displayName = 'BrowserCheckDownloadProgressResponse';
