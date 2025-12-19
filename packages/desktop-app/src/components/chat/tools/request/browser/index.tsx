// Additional browser request components - inline for efficiency
import { memo } from 'react';

import {
  ArrowRight,
  Code,
  Cpu,
  Download,
  FileText,
  Layers,
  List,
  Network,
  PlusCircle,
  RefreshCw,
  Upload,
  XCircle,
} from 'lucide-react';

import { ToolRequestProps } from '../../shared';

export { BrowserNavigateRequest } from './BrowserNavigateRequest';

// p1_browser_navigate_with_network_logs
export const BrowserNavigateWithNetworkLogsRequest = memo(({ args }: ToolRequestProps) => {
  const url = (args.url as string) || '';
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Network size={14} />
        <span className="font-medium text-sm">Navigate (with Network Logs)</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
        <code className="text-xs text-blue-200 break-all">{url}</code>
      </div>
    </div>
  );
});
BrowserNavigateWithNetworkLogsRequest.displayName = 'BrowserNavigateWithNetworkLogsRequest';

// p1_browser_execute_javascript
export const BrowserExecuteJavascriptRequest = memo(({ args }: ToolRequestProps) => {
  const code = ((args.code || args.script) as string) || '';
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <Code size={14} />
        <span className="font-medium text-sm">Execute JavaScript</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[150px]">
        {code.length > 500 ? code.slice(0, 500) + '...' : code}
      </pre>
    </div>
  );
});
BrowserExecuteJavascriptRequest.displayName = 'BrowserExecuteJavascriptRequest';

// p1_browser_list_tabs
export const BrowserListTabsRequest = memo(({ args }: ToolRequestProps) => {
  const windowId = args.windowId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Tabs</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {windowId && (
        <div className="text-xs text-slate-500">
          Browser: <code className="text-amber-300">{windowId}</code>
        </div>
      )}
    </div>
  );
});
BrowserListTabsRequest.displayName = 'BrowserListTabsRequest';

// p1_browser_select_file
export const BrowserSelectFileRequest = memo(({ args }: ToolRequestProps) => {
  const filePath = args.filePath as string | undefined;
  const selector = args.selector as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Upload size={14} />
        <span className="font-medium text-sm">Upload File to Input</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {filePath && <div className="text-xs text-slate-400 break-all">{filePath}</div>}
      <div className="text-xs text-slate-500">
        {selector ? `Selector: ${selector}` : 'Targets <input type="file"> by default.'}
      </div>
      <div className="text-xs text-slate-400 italic">
        Use this to attach files to upload fields without opening the native picker.
      </div>
    </div>
  );
});
BrowserSelectFileRequest.displayName = 'BrowserSelectFileRequest';

// p1_browser_open_tab
export const BrowserOpenTabRequest = memo(({ args }: ToolRequestProps) => {
  const url = args.url as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <PlusCircle size={14} />
        <span className="font-medium text-sm">Open New Tab</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {url && (
        <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-xs text-blue-200 break-all">{url}</code>
        </div>
      )}
    </div>
  );
});
BrowserOpenTabRequest.displayName = 'BrowserOpenTabRequest';

// p1_browser_close_tab
export const BrowserCloseTabRequest = memo(({ args }: ToolRequestProps) => {
  const tabIndex = args.tabIndex as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">
          Close Tab {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
BrowserCloseTabRequest.displayName = 'BrowserCloseTabRequest';

// p1_browser_switch_tab
export const BrowserSwitchTabRequest = memo(({ args }: ToolRequestProps) => {
  const tabIndex = args.tabIndex as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <ArrowRight size={14} />
        <span className="font-medium text-sm">
          Switch to Tab {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
BrowserSwitchTabRequest.displayName = 'BrowserSwitchTabRequest';

// p1_browser_list_browsers
export const BrowserListBrowsersRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Sessions</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
BrowserListBrowsersRequest.displayName = 'BrowserListBrowsersRequest';

// p1_browser_view_logs
export const BrowserViewLogsRequest = memo(({ args }: ToolRequestProps) => {
  const levels = args.levels as string[] | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <FileText size={14} className="text-amber-400" />
        <span className="font-medium text-sm">View Console Logs</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {levels && levels.length > 0 && (
        <div className="text-xs text-slate-500">Levels: {levels.join(', ')}</div>
      )}
    </div>
  );
});
BrowserViewLogsRequest.displayName = 'BrowserViewLogsRequest';

// p1_browser_open_electron
export const BrowserOpenElectronRequest = memo(({ args }: ToolRequestProps) => {
  const mainEntryPath = args.mainEntryPath as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-purple-300">
        <Cpu size={14} />
        <span className="font-medium text-sm">Open Electron App</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {mainEntryPath && (
        <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-xs text-slate-300 break-all">{mainEntryPath}</code>
        </div>
      )}
    </div>
  );
});
BrowserOpenElectronRequest.displayName = 'BrowserOpenElectronRequest';

// p1_browser_electron_logs
export const BrowserElectronLogsRequest = memo(({ args }: ToolRequestProps) => {
  const stream = args.stream as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <FileText size={14} className="text-purple-400" />
        <span className="font-medium text-sm">View Electron Logs</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {stream && <div className="text-xs text-slate-500">Stream: {stream}</div>}
    </div>
  );
});
BrowserElectronLogsRequest.displayName = 'BrowserElectronLogsRequest';

// p1_browser_download_file
export const BrowserDownloadFileRequest = memo(({ args }: ToolRequestProps) => {
  const url = args.url as string | undefined;
  const fileName = args.file_name as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Download size={14} />
        <span className="font-medium text-sm">Download File</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {url && (
        <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-xs text-blue-200 break-all">{url}</code>
        </div>
      )}
      {fileName && <div className="text-xs text-slate-500">Save as: {fileName}</div>}
    </div>
  );
});
BrowserDownloadFileRequest.displayName = 'BrowserDownloadFileRequest';

// p1_browser_check_download_progress
export const BrowserCheckDownloadProgressRequest = memo(({ args }: ToolRequestProps) => {
  const streamId = args.streamId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <RefreshCw size={14} />
        <span className="font-medium text-sm">Check Download Progress</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {streamId && (
        <div className="text-xs text-slate-500">
          Stream: <code className="text-amber-300">{streamId}</code>
        </div>
      )}
    </div>
  );
});
BrowserCheckDownloadProgressRequest.displayName = 'BrowserCheckDownloadProgressRequest';
