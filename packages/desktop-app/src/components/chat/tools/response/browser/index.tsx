// Additional browser response components - inline for efficiency
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileCheck,
  FileText,
  Globe,
  Layers,
  List,
  Loader2,
  XCircle,
} from 'lucide-react';

import { ToolPillIcon } from '../../../shared/ToolPillIcon';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { BrowserNavigateResponse } from './BrowserNavigateResponse';

interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

// p1_browser (action=navigate_with_network_logs)
export const BrowserNavigateWithNetworkLogsResponse = memo(
  ({ args, isError, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const result = extractTypedOutput<{
      windowId?: string;
      url?: string;
      title?: string;
      capturePath?: string;
      screenshotPath?: string;
      traceZipPath?: string;
      consoleLogsPath?: string;
      networkLogsPath?: string;
      debuggerEnabled?: boolean;
      scriptCount?: number;
      pauseOnExceptions?: string;
      browsers?: unknown[];
      count?: number;
    }>(_meta?.result, _meta);
    const url = (_meta?.url as string) || args.url || '';
    const {
      windowId,
      url: resultUrl,
      title,
      capturePath,
      screenshotPath,
      traceZipPath,
      consoleLogsPath,
      networkLogsPath,
      debuggerEnabled,
      scriptCount,
      pauseOnExceptions,
      browsers,
      count,
    } = result || {};
    const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
    const framePath = afterFrame?.path;
    const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
    return (
      <ScreenshotPreview
        screenshotUrl={screenshotUrl}
        icon={isError ? <XCircle size={12} /> : <Globe size={12} />}
        title={t('toolResponse.navigateWithNetworkLogs')}
      >
        <div className="text-[10px] text-black/65 break-all">{url}</div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.window'), value: windowId, mono: true },
            { label: t('toolResponse.labels.url'), value: resultUrl },
            { label: t('toolResponse.labels.title'), value: title },
            { label: t('toolResponse.labels.capture'), value: capturePath, mono: true },
            { label: t('toolResponse.labels.screenshot'), value: screenshotPath, mono: true },
            { label: t('toolResponse.labels.trace'), value: traceZipPath, mono: true },
            { label: t('toolResponse.labels.console'), value: consoleLogsPath, mono: true },
            { label: t('toolResponse.labels.network'), value: networkLogsPath, mono: true },
            { label: t('toolResponse.labels.debugger'), value: debuggerEnabled },
            { label: t('toolResponse.labels.scripts'), value: scriptCount },
            { label: t('toolResponse.labels.pause'), value: pauseOnExceptions },
            { label: t('toolResponse.labels.browsers'), value: browsers },
            { label: t('toolResponse.labels.count'), value: count },
          ]}
        />
      </ScreenshotPreview>
    );
  }
);
BrowserNavigateWithNetworkLogsResponse.displayName = 'BrowserNavigateWithNetworkLogsResponse';

// p1_browser (action=attach_debugger)
export const BrowserAttachDebuggerResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{
    success?: boolean;
    action?: string;
    sessionId?: string;
    windowId?: string;
    runtime?: string;
    url?: string | null;
    title?: string | null;
    capturePath?: string | null;
    traceZipPath?: string | null;
    pageHtmlPath?: string | null;
    consoleLogsPath?: string | null;
    networkRequestsPath?: string | null;
    appIcon?: string | null;
  }>(_meta?.result, _meta);
  const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
  const framePath = afterFrame?.path;
  const appIcon =
    (typeof result?.appIcon === 'string' && result.appIcon.trim().length > 0
      ? result.appIcon.trim()
      : null) ??
    (typeof _meta?.appIcon === 'string' && _meta.appIcon.trim().length > 0 ? _meta.appIcon : null);
  const screenshotUrl =
    (framePath ? resolveSessionAssetSrc([framePath]) : null) ??
    (result?.capturePath
      ? (resolveSessionAssetSrc([result.capturePath]) ?? result.capturePath)
      : null) ??
    undefined;

  return (
    <ScreenshotPreview
      screenshotUrl={screenshotUrl}
      icon={
        appIcon ? (
          <ToolPillIcon
            src={appIcon}
            sizeClassName="h-3.5 w-3.5"
            className="rounded-sm"
            fallback={isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          />
        ) : isError ? (
          <XCircle size={12} />
        ) : (
          <CheckCircle2 size={12} />
        )
      }
      title="Attach debugger"
    >
      <KeyValueGrid
        rows={[
          { label: 'Window', value: result?.windowId ?? _meta?.windowId, mono: true },
          { label: 'Runtime', value: result?.runtime ?? 'electron-automation' },
          { label: 'Session', value: result?.sessionId ?? _meta?.sessionId, mono: true },
          { label: 'Title', value: result?.title ?? _meta?.title },
          { label: 'URL', value: result?.url ?? _meta?.url },
          { label: 'Capture', value: result?.capturePath, mono: true },
          { label: 'Trace', value: result?.traceZipPath, mono: true },
          { label: 'Console', value: result?.consoleLogsPath, mono: true },
        ]}
      />
    </ScreenshotPreview>
  );
});
BrowserAttachDebuggerResponse.displayName = 'BrowserAttachDebuggerResponse';

// p1_browser (action=execute_javascript)
export const BrowserExecuteJavascriptResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const stdout =
    result?.consoleOutput?.join('\n') ||
    (result?.result !== undefined ? String(result.result) : null);
  const stderr = result?.error;
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex,
    url,
    title,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs,
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  const visibleLogs = Array.isArray(logs) && logs.length === 0 ? undefined : logs;
  const visibleTotalCount =
    Array.isArray(logs) && logs.length === 0 && totalCount === 0 ? undefined : totalCount;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.javascriptResult')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: visibleLogs },
          { label: t('toolResponse.labels.total'), value: visibleTotalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
      {stdout && (
        <pre className="px-2 py-1.5 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[120px]">
          {stdout}
        </pre>
      )}
      {stderr && (
        <pre className="px-2 py-1.5 rounded bg-rose-900/30 border border-rose-700/40 text-xs text-rose-300 font-mono overflow-x-auto max-h-[80px]">
          {stderr}
        </pre>
      )}
    </div>
  );
});
BrowserExecuteJavascriptResponse.displayName = 'BrowserExecuteJavascriptResponse';

// p1_browser (action=list_tabs)
export const BrowserListTabsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: Array<{ title?: string; url?: string; active?: boolean }>;
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex,
    url,
    title,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs || [],
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  const tabList = tabs || [];
  const appIcon =
    typeof _meta?.appIcon === 'string' && _meta.appIcon.trim().length > 0
      ? _meta.appIcon.trim()
      : null;
  const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
  const latestFrame = _meta?.latestFrame as CapturedFrame | undefined;
  const framePath = afterFrame?.path || latestFrame?.path;
  const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
  return (
    <ScreenshotPreview
      screenshotUrl={screenshotUrl}
      icon={
        appIcon ? (
          <ToolPillIcon
            src={appIcon}
            sizeClassName="h-3.5 w-3.5"
            fallback={isError ? <XCircle size={12} /> : <Layers size={12} />}
          />
        ) : isError ? (
          <XCircle size={12} />
        ) : (
          <Layers size={12} />
        )
      }
      title={t('toolResponse.tabCount', { count: tabList.length })}
    >
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logs },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
      {tabList.length > 0 && (
        <div className="space-y-1 max-h-[100px] overflow-y-auto">
          {tabList.slice(0, 10).map((tab, i) => (
            <div
              key={i}
              className={`text-xs px-2 py-1 rounded ${tab.active ? 'bg-blue-500/20 text-blue-200' : 'bg-slate-800 text-slate-400'}`}
            >
              {tab.title || tab.url || t('toolResponse.tabFallback', { index: i })}
            </div>
          ))}
          {tabList.length > 10 && (
            <div className="text-xs text-slate-500">
              {t('toolResponse.andMore', { count: tabList.length - 10 })}
            </div>
          )}
        </div>
      )}
    </ScreenshotPreview>
  );
});
BrowserListTabsResponse.displayName = 'BrowserListTabsResponse';

export const BrowserListWindowsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{
    success?: boolean;
    totalWindows?: number;
    activeWindowIndex?: number;
    windows?: Array<{
      browserWindowId?: number | string;
      totalTabs?: number;
      activeTabId?: number;
      activeTabTitle?: string;
      activeTabUrl?: string;
    }>;
    error?: string;
  }>(_meta?.result, _meta);

  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Layers size={12} />}
        <span className="font-medium text-xs">Browser Windows</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Total windows', value: result?.totalWindows },
          { label: 'Active window', value: result?.activeWindowIndex },
          { label: 'Windows', value: result?.windows },
          { label: 'Error', value: result?.error },
        ]}
      />
    </div>
  );
});
BrowserListWindowsResponse.displayName = 'BrowserListWindowsResponse';

// p1_browser (action=select_file)
export const BrowserSelectFileResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex,
    url,
    title,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs,
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  const inputFilePath = (args.filePath || args.fileName) as string | undefined;
  const resolvedFileName =
    fileName || (_meta?.fileName as string) || (args.fileName as string) || undefined;
  const resolvedFileType = fileType || (_meta?.fileType as string) || undefined;
  const summary = resolvedFileName || inputFilePath;

  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <FileCheck size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.uploadFailed') : t('toolResponse.fileUploadedToInput')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logs },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: resolvedFileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: resolvedFileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath || inputFilePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
      {summary && <div className="text-xs text-slate-400 break-all">{summary}</div>}
      {resolvedFileType && <div className="text-xs text-slate-500">{resolvedFileType}</div>}
      {!isError && (
        <div className="text-xs text-slate-500">{t('toolResponse.fileInjectionDescription')}</div>
      )}
    </div>
  );
});
BrowserSelectFileResponse.displayName = 'BrowserSelectFileResponse';

// p1_browser (action=open_tab) - reuse BrowserNavigateResponse
export { BrowserNavigateResponse as BrowserOpenTabResponse } from './BrowserNavigateResponse';

// p1_browser (action=close_tab)
export const BrowserCloseTabResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex: resultTabIndex,
    url,
    title,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs,
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  const tabIndex = args.tabIndex as number | undefined;
  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        <span className="font-medium text-xs">
          {tabIndex !== undefined
            ? t('toolResponse.tabClosedNum', { num: tabIndex })
            : t('toolResponse.tabClosed')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: resultTabIndex ?? tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logs },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
    </div>
  );
});
BrowserCloseTabResponse.displayName = 'BrowserCloseTabResponse';

// p1_browser (action=switch_tab)
export const BrowserSwitchTabResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex: resultTabIndex,
    url,
    title: resultTitle,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs,
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  const tabIndex = args.tabIndex as number | undefined;
  const title =
    (typeof _meta?.title === 'string' ? _meta.title : undefined) ?? resultTitle ?? undefined;
  const resolvedUrl = (typeof _meta?.url === 'string' ? _meta.url : undefined) ?? url ?? undefined;
  const appIcon =
    typeof _meta?.appIcon === 'string' && _meta.appIcon.trim().length > 0
      ? _meta.appIcon.trim()
      : null;
  const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
  const latestFrame = _meta?.latestFrame as CapturedFrame | undefined;
  const framePath = afterFrame?.path || latestFrame?.path;
  const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
  return (
    <ScreenshotPreview
      screenshotUrl={screenshotUrl}
      icon={
        appIcon ? (
          <ToolPillIcon
            src={appIcon}
            sizeClassName="h-3.5 w-3.5"
            className="rounded-sm"
            fallback={isError ? <XCircle size={12} /> : <ArrowRight size={12} />}
          />
        ) : isError ? (
          <XCircle size={12} />
        ) : (
          <ArrowRight size={12} />
        )
      }
      title={
        title
          ? `Switch tab · ${title}`
          : tabIndex !== undefined
            ? t('toolResponse.switchedToTabNum', { num: tabIndex })
            : t('toolResponse.switchedToTab')
      }
    >
      {resolvedUrl && <div className="text-[10px] break-all text-black/65">{resolvedUrl}</div>}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: resultTabIndex ?? tabIndex },
          { label: t('toolResponse.labels.url'), value: resolvedUrl },
          { label: t('toolResponse.labels.title'), value: resultTitle },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logs },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
    </ScreenshotPreview>
  );
});
BrowserSwitchTabResponse.displayName = 'BrowserSwitchTabResponse';

// p1_browser (action=list)
export const BrowserListBrowsersResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    windowId?: string;
    url?: string;
    title?: string;
    capturePath?: string;
    screenshotPath?: string;
    traceZipPath?: string;
    consoleLogsPath?: string;
    networkLogsPath?: string;
    debuggerEnabled?: boolean;
    scriptCount?: number;
    pauseOnExceptions?: string;
    browsers?: unknown[];
    count?: number;
  }>(_meta?.result, _meta);
  const count = Array.isArray(result?.browsers) ? result.browsers.length : 0;
  const {
    windowId,
    url,
    title,
    capturePath,
    screenshotPath,
    traceZipPath,
    consoleLogsPath,
    networkLogsPath,
    debuggerEnabled,
    scriptCount,
    pauseOnExceptions,
    browsers,
    count: resultCount,
  } = result || {};
  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <List size={12} />}
        <span className="font-medium text-xs">
          {t('toolResponse.browserSessionCount', { count })}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.window'), value: windowId, mono: true },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.capture'), value: capturePath, mono: true },
          { label: t('toolResponse.labels.screenshot'), value: screenshotPath, mono: true },
          { label: t('toolResponse.labels.trace'), value: traceZipPath, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleLogsPath, mono: true },
          { label: t('toolResponse.labels.network'), value: networkLogsPath, mono: true },
          { label: t('toolResponse.labels.debugger'), value: debuggerEnabled },
          { label: t('toolResponse.labels.scripts'), value: scriptCount },
          { label: t('toolResponse.labels.pause'), value: pauseOnExceptions },
          { label: t('toolResponse.labels.browsers'), value: browsers },
          { label: t('toolResponse.labels.count'), value: resultCount ?? count },
        ]}
      />
    </div>
  );
});
BrowserListBrowsersResponse.displayName = 'BrowserListBrowsersResponse';

// p1_browser (action=view_logs)
export const BrowserViewLogsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ logs?: Array<{ level?: string; text?: string }> }>(
    _meta?.result,
    _meta
  );
  const output = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex,
    url,
    title,
    remainingTabs,
    logs: logResult,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: output?.success,
    operation: output?.operation,
    actionResult: output?.result,
    consoleOutput: output?.consoleOutput,
    error: output?.error,
    tabs: output?.tabs,
    activeTabIndex: output?.activeTabIndex,
    tabIndex: output?.tabIndex,
    url: output?.url,
    title: output?.title,
    remainingTabs: output?.remainingTabs,
    logs: output?.logs,
    totalCount: output?.totalCount,
    page: output?.page,
    fileName: output?.fileName,
    fileSize: output?.fileSize,
    fileType: output?.fileType,
    streamId: output?.streamId,
    filePath: output?.filePath,
    status: output?.status,
    progress: output?.progress,
  };
  const logs = result?.logs || [];
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <FileText size={12} />}
        <span className="font-medium text-xs">
          {t('toolResponse.logCount', { count: logs.length })}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logResult },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
      {logs.length > 0 && (
        <div className="space-y-1 max-h-[100px] overflow-y-auto">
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

// p1_browser (action=download_file)
export const BrowserDownloadFileResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    result?: unknown;
    consoleOutput?: string[];
    error?: string;
    tabs?: unknown[];
    activeTabIndex?: number;
    tabIndex?: number;
    url?: string;
    title?: string;
    remainingTabs?: number;
    logs?: unknown[];
    totalCount?: number;
    page?: number;
    fileName?: string;
    fileSize?: number;
    fileType?: string;
    streamId?: string;
    filePath?: string;
    status?: string;
    progress?: number;
  }>(_meta?.result, _meta);
  const {
    success,
    operation,
    actionResult,
    consoleOutput,
    error,
    tabs,
    activeTabIndex,
    tabIndex,
    url,
    title,
    remainingTabs,
    logs,
    totalCount,
    page,
    fileName,
    fileSize,
    fileType,
    streamId,
    filePath,
    status,
    progress,
  } = {
    success: result?.success,
    operation: result?.operation,
    actionResult: result?.result,
    consoleOutput: result?.consoleOutput,
    error: result?.error,
    tabs: result?.tabs,
    activeTabIndex: result?.activeTabIndex,
    tabIndex: result?.tabIndex,
    url: result?.url,
    title: result?.title,
    remainingTabs: result?.remainingTabs,
    logs: result?.logs,
    totalCount: result?.totalCount,
    page: result?.page,
    fileName: result?.fileName,
    fileSize: result?.fileSize,
    fileType: result?.fileType,
    streamId: result?.streamId,
    filePath: result?.filePath,
    status: result?.status,
    progress: result?.progress,
  };
  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Download size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.downloadFailed') : t('toolResponse.downloadStarted')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: success },
          { label: t('toolResponse.labels.operation'), value: operation },
          { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
          { label: t('toolResponse.labels.console'), value: consoleOutput },
          { label: t('toolResponse.labels.error'), value: error },
          { label: t('toolResponse.labels.tabs'), value: tabs },
          { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
          { label: t('toolResponse.labels.tab'), value: tabIndex },
          { label: t('toolResponse.labels.url'), value: url },
          { label: t('toolResponse.labels.title'), value: title },
          { label: t('toolResponse.labels.remaining'), value: remainingTabs },
          { label: t('toolResponse.labels.logs'), value: logs },
          { label: t('toolResponse.labels.total'), value: totalCount },
          { label: t('toolResponse.labels.page'), value: page },
          { label: t('toolResponse.labels.file'), value: fileName },
          { label: t('toolResponse.labels.size'), value: fileSize },
          { label: t('toolResponse.labels.type'), value: fileType },
          { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
          { label: t('toolResponse.labels.path'), value: filePath, mono: true },
          { label: t('toolResponse.labels.status'), value: status },
          { label: t('toolResponse.labels.progress'), value: progress },
        ]}
      />
      {fileName && (
        <div className="text-xs text-slate-400">{t('toolResponse.file', { name: fileName })}</div>
      )}
      {filePath && <div className="text-xs text-slate-500 break-all">{filePath}</div>}
    </div>
  );
});
BrowserDownloadFileResponse.displayName = 'BrowserDownloadFileResponse';

// p1_browser (action=check_download_progress)
export const BrowserCheckDownloadProgressResponse = memo(
  ({ isError, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const result = extractTypedOutput<{
      success?: boolean;
      operation?: string;
      result?: unknown;
      consoleOutput?: string[];
      error?: string;
      tabs?: unknown[];
      activeTabIndex?: number;
      tabIndex?: number;
      url?: string;
      title?: string;
      remainingTabs?: number;
      logs?: unknown[];
      totalCount?: number;
      page?: number;
      fileName?: string;
      fileSize?: number;
      fileType?: string;
      streamId?: string;
      filePath?: string;
      status?: string;
      progress?: number;
    }>(_meta?.result, _meta);
    const {
      success,
      operation,
      actionResult,
      consoleOutput,
      error,
      tabs,
      activeTabIndex,
      tabIndex,
      url,
      title,
      remainingTabs,
      logs,
      totalCount,
      page,
      fileName,
      fileSize,
      fileType,
      streamId,
      filePath,
      status,
      progress,
    } = {
      success: result?.success,
      operation: result?.operation,
      actionResult: result?.result,
      consoleOutput: result?.consoleOutput,
      error: result?.error,
      tabs: result?.tabs,
      activeTabIndex: result?.activeTabIndex,
      tabIndex: result?.tabIndex,
      url: result?.url,
      title: result?.title,
      remainingTabs: result?.remainingTabs,
      logs: result?.logs,
      totalCount: result?.totalCount,
      page: result?.page,
      fileName: result?.fileName,
      fileSize: result?.fileSize,
      fileType: result?.fileType,
      streamId: result?.streamId,
      filePath: result?.filePath,
      status: result?.status,
      progress: result?.progress,
    };
    const isComplete = status === 'completed';
    const isRunning = status === 'running';
    return (
      <div className="space-y-1">
        <div
          className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : isComplete ? 'text-emerald-300' : 'text-blue-300'}`}
        >
          {isError ? (
            <XCircle size={12} />
          ) : isRunning ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <CheckCircle2 size={12} />
          )}
          <span className="font-medium text-xs">
            {isError
              ? t('toolResponse.downloadError')
              : isComplete
                ? t('toolResponse.downloadComplete')
                : progress
                  ? t('toolResponse.downloadingProgress', { percent: Math.round(progress) })
                  : t('toolResponse.downloading')}
          </span>
        </div>
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.success'), value: success },
            { label: t('toolResponse.labels.operation'), value: operation },
            { label: t('toolResponse.labels.result'), value: actionResult, mono: true },
            { label: t('toolResponse.labels.console'), value: consoleOutput },
            { label: t('toolResponse.labels.error'), value: error },
            { label: t('toolResponse.labels.tabs'), value: tabs },
            { label: t('toolResponse.labels.activeTab'), value: activeTabIndex },
            { label: t('toolResponse.labels.tab'), value: tabIndex },
            { label: t('toolResponse.labels.url'), value: url },
            { label: t('toolResponse.labels.title'), value: title },
            { label: t('toolResponse.labels.remaining'), value: remainingTabs },
            { label: t('toolResponse.labels.logs'), value: logs },
            { label: t('toolResponse.labels.total'), value: totalCount },
            { label: t('toolResponse.labels.page'), value: page },
            { label: t('toolResponse.labels.file'), value: fileName },
            { label: t('toolResponse.labels.size'), value: fileSize },
            { label: t('toolResponse.labels.type'), value: fileType },
            { label: t('toolResponse.labels.stream'), value: streamId, mono: true },
            { label: t('toolResponse.labels.path'), value: filePath, mono: true },
            { label: t('toolResponse.labels.status'), value: status },
            { label: t('toolResponse.labels.progress'), value: progress },
          ]}
        />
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
