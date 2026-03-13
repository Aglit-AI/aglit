// Additional browser request components - inline for efficiency
import { useTypedTranslation } from '@/i18n';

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

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

export { BrowserNavigateRequest } from './BrowserNavigateRequest';

// p1_browser (action=navigate_with_network_logs)
export const BrowserNavigateWithNetworkLogsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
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
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : '';
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Network size={12} />
        <span className="font-medium text-xs">{t('toolRequest.navigateWithNetworkLogs')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      <div className="px-2 py-1.5 rounded bg-slate-800 border border-slate-700/60">
        <code className="text-[10px] text-blue-200 break-all">{resolvedUrl}</code>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.browser'), value: browserType },
          { label: t('toolRequest.labels.display'), value: displayNumber },
          { label: t('toolRequest.labels.cookies'), value: initialCookies },
          { label: t('toolRequest.labels.pauseStart'), value: pauseOnStart },
          { label: t('toolRequest.labels.pauseErrors'), value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserNavigateWithNetworkLogsRequest.displayName = 'BrowserNavigateWithNetworkLogsRequest';

// p1_browser (action=execute_javascript)
export const BrowserExecuteJavascriptRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const script = ((code || (args.script as string)) as string) || '';
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-amber-300">
        <Code size={12} />
        <span className="font-medium text-xs">{t('toolRequest.executeJavascript')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      <pre className="px-2 py-1.5 rounded bg-slate-900 border border-slate-700/60 text-[10px] text-slate-300 font-mono overflow-x-auto max-h-[100px]">
        {script.length > 500 ? script.slice(0, 500) + '...' : script}
      </pre>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserExecuteJavascriptRequest.displayName = 'BrowserExecuteJavascriptRequest';

// p1_browser (action=list_tabs)
export const BrowserListTabsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const resolvedWindowId = typeof windowId === 'string' ? windowId : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Layers size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.listBrowserTabs')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {resolvedWindowId && (
        <div className="text-[10px] text-slate-500">
          Browser: <code className="text-amber-300">{resolvedWindowId}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserListTabsRequest.displayName = 'BrowserListTabsRequest';

export const BrowserListWindowsRequest = memo(({ args }: ToolRequestProps) => {
  const {
    x_aglit_ai_tool_reason,
    windowId,
    browserWindowId,
    sessionId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Layers size={12} className="text-blue-400" />
        <span className="font-medium text-xs">List Browser Windows</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Browser', value: windowId, mono: true },
          { label: 'Native window', value: browserWindowId, mono: true },
          { label: 'Session', value: sessionId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserListWindowsRequest.displayName = 'BrowserListWindowsRequest';

// p1_browser (action=select_file)
export const BrowserSelectFileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const resolvedFilePath = typeof filePath === 'string' ? filePath : undefined;
  const resolvedSelector = typeof selector === 'string' ? selector : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Upload size={12} />
        <span className="font-medium text-xs">{t('toolRequest.uploadFileToInput')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {resolvedFilePath && (
        <div className="text-[10px] text-slate-400 break-all">{resolvedFilePath}</div>
      )}
      <div className="text-[10px] text-slate-500">
        {resolvedSelector
          ? `Selector: ${resolvedSelector}`
          : 'Targets <input type="file"> by default.'}
      </div>
      <div className="text-[10px] text-slate-400 italic">
        Use this to attach files to upload fields without opening the native picker.
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserSelectFileRequest.displayName = 'BrowserSelectFileRequest';

// p1_browser (action=open_tab)
export const BrowserOpenTabRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <PlusCircle size={12} />
        <span className="font-medium text-xs">{t('toolRequest.openNewTab')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {resolvedUrl && (
        <div className="px-2 py-1.5 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-[10px] text-blue-200 break-all">{resolvedUrl}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserOpenTabRequest.displayName = 'BrowserOpenTabRequest';

// p1_browser (action=close_tab)
export const BrowserCloseTabRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-rose-300">
        <XCircle size={12} />
        <span className="font-medium text-xs">
          {tabIndex !== undefined
            ? t('toolRequest.closeTabNumber', { index: tabIndex })
            : t('toolRequest.closeTab')}
        </span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserCloseTabRequest.displayName = 'BrowserCloseTabRequest';

// p1_browser (action=switch_tab)
export const BrowserSwitchTabRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <ArrowRight size={12} />
        <span className="font-medium text-xs">
          {tabIndex !== undefined
            ? t('toolRequest.switchToTabNumber', { index: tabIndex })
            : t('toolRequest.switchTab')}
        </span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserSwitchTabRequest.displayName = 'BrowserSwitchTabRequest';

// p1_browser (action=list)
export const BrowserListBrowsersRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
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
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <List size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.listBrowserSessions')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.browser'), value: browserType },
          { label: t('toolRequest.labels.display'), value: displayNumber },
          { label: t('toolRequest.labels.cookies'), value: initialCookies },
          { label: t('toolRequest.labels.pauseStart'), value: pauseOnStart },
          { label: t('toolRequest.labels.pauseErrors'), value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserListBrowsersRequest.displayName = 'BrowserListBrowsersRequest';

// p1_browser (action=view_logs)
export const BrowserViewLogsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <FileText size={12} className="text-amber-400" />
        <span className="font-medium text-xs">{t('toolRequest.viewConsoleLogs')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {Array.isArray(levels) && levels.length > 0 && (
        <div className="text-[10px] text-slate-500">Levels: {(levels as string[]).join(', ')}</div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserViewLogsRequest.displayName = 'BrowserViewLogsRequest';

// p1_browser (action=download_file)
export const BrowserDownloadFileRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : undefined;
  const resolvedFileName = typeof file_name === 'string' ? file_name : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Download size={12} />
        <span className="font-medium text-xs">{t('toolRequest.downloadFile')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {resolvedUrl && (
        <div className="px-2 py-1.5 rounded bg-slate-800 border border-slate-700/60">
          <code className="text-[10px] text-blue-200 break-all">{resolvedUrl}</code>
        </div>
      )}
      {resolvedFileName && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.saveAs', { fileName: resolvedFileName })}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
          { label: t('toolRequest.labels.stream'), value: streamId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserDownloadFileRequest.displayName = 'BrowserDownloadFileRequest';

// p1_browser (action=check_download_progress)
export const BrowserCheckDownloadProgressRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    windowId,
    url,
    tabIndex,
    code,
    x_aglit_ai_tool_reason,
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
    streamId,
  } = args as Record<string, unknown>;
  const effectiveReason = x_aglit_ai_tool_reason as string | undefined;
  const resolvedStreamId = typeof streamId === 'string' ? streamId : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <RefreshCw size={12} />
        <span className="font-medium text-xs">{t('toolRequest.checkDownloadProgress')}</span>
      </div>
      {effectiveReason && (
        <div className="text-[10px] text-slate-500 italic">{effectiveReason}</div>
      )}
      {resolvedStreamId && (
        <div className="text-[10px] text-slate-500">
          Stream: <code className="text-amber-300">{resolvedStreamId}</code>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.url'), value: url },
          { label: t('toolRequest.labels.tab'), value: tabIndex },
          { label: t('toolRequest.labels.code'), value: code, mono: true },
          { label: t('toolRequest.labels.timeout'), value: timeout },
          { label: t('toolRequest.labels.levels'), value: levels },
          { label: t('toolRequest.labels.page'), value: page },
          { label: t('toolRequest.labels.pageSize'), value: pageSize },
          { label: t('toolRequest.labels.search'), value: search },
          { label: t('toolRequest.labels.args'), value: includeArguments },
          { label: t('toolRequest.labels.console'), value: forceOpenConsole },
          { label: t('toolRequest.labels.context'), value: context, mono: true },
          { label: t('toolRequest.labels.file'), value: filePath, mono: true },
          { label: t('toolRequest.labels.selector'), value: selector },
          { label: t('toolRequest.labels.fileName'), value: file_name },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
        ]}
      />
    </div>
  );
});
BrowserCheckDownloadProgressRequest.displayName = 'BrowserCheckDownloadProgressRequest';
