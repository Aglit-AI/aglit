// Additional browser request components - inline for efficiency
import { memo } from 'react';

import {
  ArrowRight,
  Code,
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
import { KeyValueGrid } from '../../browserPreviewUtils';

export { BrowserNavigateRequest } from './BrowserNavigateRequest';

// p1_browser_session (operation=navigate_with_network_logs)
export const BrowserNavigateWithNetworkLogsRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    url,
    windowId,
    browserType,
    displayNumber,
    initialCookies,
    pauseOnStart,
    pauseOnExceptions,
  } = args as Record<string, unknown>;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : '';
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Network size={14} />
        <span className="font-medium text-sm">Navigate (with Network Logs)</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
        <code className="text-xs text-blue-200 break-all">{resolvedUrl}</code>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Browser', value: browserType },
          { label: 'Display', value: displayNumber },
          { label: 'Cookies', value: initialCookies },
          { label: 'Pause Start', value: pauseOnStart },
          { label: 'Pause Errors', value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserNavigateWithNetworkLogsRequest.displayName = 'BrowserNavigateWithNetworkLogsRequest';

// p1_browser_action (operation=execute_javascript)
export const BrowserExecuteJavascriptRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const script = ((code || (args.script as string)) as string) || '';
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <Code size={14} />
        <span className="font-medium text-sm">Execute JavaScript</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[150px]">
        {script.length > 500 ? script.slice(0, 500) + '...' : script}
      </pre>
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Tab', value: tabIndex },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserExecuteJavascriptRequest.displayName = 'BrowserExecuteJavascriptRequest';

// p1_browser_action (operation=list_tabs)
export const BrowserListTabsRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const resolvedWindowId = typeof windowId === 'string' ? windowId : undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layers size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Tabs</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {resolvedWindowId && (
        <div className="text-xs text-slate-500">
          Browser: <code className="text-amber-300">{resolvedWindowId}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'URL', value: url },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserListTabsRequest.displayName = 'BrowserListTabsRequest';

// p1_browser_action (operation=select_file)
export const BrowserSelectFileRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const resolvedFilePath = typeof filePath === 'string' ? filePath : undefined;
  const resolvedSelector = typeof selector === 'string' ? selector : undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Upload size={14} />
        <span className="font-medium text-sm">Upload File to Input</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {resolvedFilePath && (
        <div className="text-xs text-slate-400 break-all">{resolvedFilePath}</div>
      )}
      <div className="text-xs text-slate-500">
        {resolvedSelector
          ? `Selector: ${resolvedSelector}`
          : 'Targets <input type="file"> by default.'}
      </div>
      <div className="text-xs text-slate-400 italic">
        Use this to attach files to upload fields without opening the native picker.
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserSelectFileRequest.displayName = 'BrowserSelectFileRequest';

// p1_browser_action (operation=open_tab)
export const BrowserOpenTabRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <PlusCircle size={14} />
        <span className="font-medium text-sm">Open New Tab</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {resolvedUrl && (
        <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-xs text-blue-200 break-all">{resolvedUrl}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserOpenTabRequest.displayName = 'BrowserOpenTabRequest';

// p1_browser_action (operation=close_tab)
export const BrowserCloseTabRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">
          Close Tab {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserCloseTabRequest.displayName = 'BrowserCloseTabRequest';

// p1_browser_action (operation=switch_tab)
export const BrowserSwitchTabRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <ArrowRight size={14} />
        <span className="font-medium text-sm">
          Switch to Tab {tabIndex !== undefined ? `#${tabIndex}` : ''}
        </span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserSwitchTabRequest.displayName = 'BrowserSwitchTabRequest';

// p1_browser_session (operation=list)
export const BrowserListBrowsersRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    url,
    windowId,
    browserType,
    displayNumber,
    initialCookies,
    pauseOnStart,
    pauseOnExceptions,
  } = args as Record<string, unknown>;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Browser Sessions</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'URL', value: url },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Browser', value: browserType },
          { label: 'Display', value: displayNumber },
          { label: 'Cookies', value: initialCookies },
          { label: 'Pause Start', value: pauseOnStart },
          { label: 'Pause Errors', value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserListBrowsersRequest.displayName = 'BrowserListBrowsersRequest';

// p1_browser_action (operation=view_logs)
export const BrowserViewLogsRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <FileText size={14} className="text-amber-400" />
        <span className="font-medium text-sm">View Console Logs</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {Array.isArray(levels) && levels.length > 0 && (
        <div className="text-xs text-slate-500">
          Levels: {(levels as string[]).join(', ')}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserViewLogsRequest.displayName = 'BrowserViewLogsRequest';

// p1_browser_action (operation=download_file)
export const BrowserDownloadFileRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : undefined;
  const resolvedFileName = typeof file_name === 'string' ? file_name : undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Download size={14} />
        <span className="font-medium text-sm">Download File</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {resolvedUrl && (
        <div className="px-3 py-2 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-xs text-blue-200 break-all">{resolvedUrl}</code>
        </div>
      )}
      {resolvedFileName && (
        <div className="text-xs text-slate-500">Save as: {resolvedFileName}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'Session', value: sessionId, mono: true },
          { label: 'Stream', value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserDownloadFileRequest.displayName = 'BrowserDownloadFileRequest';

// p1_browser_action (operation=check_download_progress)
export const BrowserCheckDownloadProgressRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    reason,
    context,
    timeout,
    levels,
    page,
    pageSize,
    search,
    includeArguments,
    forceOpenConsole,
    filePath,
    selector,
    file_name,
    sessionId,
    x_aglit_ai_tool_reason,
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = (reason || x_aglit_ai_tool_reason) as string | undefined;
  const resolvedStreamId = typeof streamId === 'string' ? streamId : undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <RefreshCw size={14} />
        <span className="font-medium text-sm">Check Download Progress</span>
      </div>
      {effectiveReason && <div className="text-xs text-slate-500 italic">{effectiveReason}</div>}
      {resolvedStreamId && (
        <div className="text-xs text-slate-500">
          Stream: <code className="text-amber-300">{resolvedStreamId}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'URL', value: url },
          { label: 'Tab', value: tabIndex },
          { label: 'Code', value: code, mono: true },
          { label: 'Timeout', value: timeout },
          { label: 'Levels', value: levels },
          { label: 'Page', value: page },
          { label: 'Page Size', value: pageSize },
          { label: 'Search', value: search },
          { label: 'Args', value: includeArguments },
          { label: 'Console', value: forceOpenConsole },
          { label: 'Context', value: context, mono: true },
          { label: 'File', value: filePath, mono: true },
          { label: 'Selector', value: selector },
          { label: 'File Name', value: file_name },
          { label: 'Session', value: sessionId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserCheckDownloadProgressRequest.displayName = 'BrowserCheckDownloadProgressRequest';
