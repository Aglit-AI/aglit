import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import {
  AppWindow,
  ChevronDown,
  Globe2,
  Loader2,
  Monitor,
  MousePointer2,
  RefreshCw,
} from 'lucide-react';

import { typedApi } from '../../../api/desktop-api';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { getRemoteDeviceId, getRemoteWorkspaceIdFromLocation } from '../../../config/api';
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { Dialog } from '../../Dialog';

export type AppControlWindowInfo = {
  id: string;
  title: string;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isFrontmost?: boolean;
  windowNumber?: number;
};

export type AppControlApplicationInfo = {
  name: string;
  appId: string;
  frontmost?: boolean;
  windows?: AppControlWindowInfo[];
  icon?: string | null;
};

export type BrowserControlTabInfo = {
  tabId: number;
  windowId?: string;
  browserName?: string;
  browserIcon?: string | null;
  browserAppId?: string;
  title: string;
  url: string;
  isActive?: boolean;
};

export type AppControlTarget =
  | {
      type: 'desktop';
    }
  | {
      type: 'browser';
      tab: BrowserControlTabInfo;
    }
  | {
      type: 'app';
      app: AppControlApplicationInfo;
      window?: AppControlWindowInfo;
    };

type AppControlPickerDialogProps = {
  agentId?: string | null;
  deviceId?: string | null;
  isOpen: boolean;
  onClose: () => void;
  onSelectTarget: (target: AppControlTarget) => Promise<void> | void;
  sessionId?: string | null;
  workspaceId?: string | null;
};

const withTimeout = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]);

const looksLikeHtmlDocument = (value: string): boolean =>
  /<!doctype\s+html|<html[\s>]/i.test(value);

const getReadablePickerError = (error: unknown, fallback: string): string => {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message ?? '')
          : '';
  const message = rawMessage.trim();
  if (!message) {
    return fallback;
  }
  if (looksLikeHtmlDocument(message)) {
    return 'The desktop returned an HTML error page instead of app data. Reconnect the desktop stream and try again.';
  }
  if (message.length > 240) {
    return `${message.slice(0, 237)}...`;
  }
  return message;
};

const shouldUseRemoteRuntimeForPicker = (): boolean => {
  if (getRemoteRuntime().enabled) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = window.location?.pathname ?? '';
  return (
    pathname === '/remote-access' ||
    pathname.startsWith('/remote-access/') ||
    pathname.startsWith('/devices/')
  );
};

const fetchRemotePickerJson = async <T,>(
  path: string,
  sessionId?: string | null,
  deviceId?: string | null,
  workspaceId?: string | null
): Promise<T> => {
  const runtime = getRemoteRuntime();
  const url = new URL(path, 'https://runtime.local');
  if (sessionId?.trim()) {
    url.searchParams.set('sessionId', sessionId.trim());
  }
  const scopedWorkspaceId =
    workspaceId?.trim() || runtime.workspaceId?.trim() || getRemoteWorkspaceIdFromLocation();
  if (scopedWorkspaceId) {
    url.searchParams.set('workspaceId', scopedWorkspaceId);
  }
  const scopedDeviceId = deviceId?.trim() || getRemoteDeviceId();
  if (scopedDeviceId) {
    url.searchParams.set('deviceId', scopedDeviceId);
  }
  const requestPath = `${url.pathname}${url.search}`;
  return getRuntimeAPI().fetchJson<T>('GET', requestPath, undefined, {
    cache: 'no-store',
    sessionId: sessionId?.trim() || undefined,
  });
};

const fetchRunningApplications = async (
  sessionId?: string | null,
  deviceId?: string | null,
  workspaceId?: string | null
): Promise<{ applications?: unknown }> => {
  if (shouldUseRemoteRuntimeForPicker()) {
    return fetchRemotePickerJson<{ applications?: unknown }>(
      '/desktop-sessions/running-applications',
      sessionId,
      deviceId,
      workspaceId
    );
  }
  return typedApi.get('/desktop-sessions/running-applications');
};

const fetchBrowserTabs = async (
  sessionId?: string | null,
  deviceId?: string | null,
  workspaceId?: string | null
): Promise<{ tabs?: unknown }> => {
  if (shouldUseRemoteRuntimeForPicker()) {
    return fetchRemotePickerJson<{ tabs?: unknown }>(
      '/desktop-sessions/browser-tabs',
      sessionId,
      deviceId,
      workspaceId
    );
  }
  return typedApi.get('/desktop-sessions/browser-tabs' as any) as Promise<{ tabs?: unknown }>;
};

const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

const BROWSER_APP_IDS = new Set([
  'com.google.chrome',
  'com.google.chrome.beta',
  'com.google.chrome.canary',
  'com.google.chrome.dev',
  'browser',
]);

const isBrowserApplication = (appId: string): boolean =>
  BROWSER_APP_IDS.has(appId.trim().toLowerCase());

const normalizeApplications = (value: unknown): AppControlApplicationInfo[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const applications: AppControlApplicationInfo[] = [];

  value.forEach(item => {
    if (!item || typeof item !== 'object') {
      return;
    }
    const record = item as Record<string, unknown>;
    const appId =
      typeof record.appId === 'string'
        ? record.appId.trim()
        : typeof record.bundleId === 'string'
          ? record.bundleId.trim()
          : typeof record.id === 'string'
            ? record.id.trim()
            : '';
    const name =
      typeof record.name === 'string' && record.name.trim().length > 0
        ? record.name.trim()
        : typeof record.appName === 'string' && record.appName.trim().length > 0
          ? record.appName.trim()
          : appId;
    if (!appId || !name || isBrowserApplication(appId)) {
      return;
    }

    const windows: AppControlWindowInfo[] = [];
    if (Array.isArray(record.windows)) {
      record.windows.forEach(window => {
        if (!window || typeof window !== 'object') {
          return;
        }
        const windowRecord = window as Record<string, unknown>;
        const idValue = windowRecord.id ?? windowRecord.windowId ?? windowRecord.windowNumber;
        const id =
          typeof idValue === 'string'
            ? idValue.trim()
            : typeof idValue === 'number' && Number.isFinite(idValue)
              ? String(idValue)
              : '';
        if (!id) {
          return;
        }
        const title =
          typeof windowRecord.title === 'string'
            ? windowRecord.title
            : typeof windowRecord.windowTitle === 'string'
              ? windowRecord.windowTitle
              : '';
        windows.push({
          id,
          title,
          bounds:
            windowRecord.bounds && typeof windowRecord.bounds === 'object'
              ? (windowRecord.bounds as AppControlWindowInfo['bounds'])
              : undefined,
          isFrontmost:
            typeof windowRecord.isFrontmost === 'boolean'
              ? windowRecord.isFrontmost
              : typeof windowRecord.frontmost === 'boolean'
                ? windowRecord.frontmost
                : undefined,
          windowNumber:
            typeof windowRecord.windowNumber === 'number' &&
            Number.isFinite(windowRecord.windowNumber)
              ? windowRecord.windowNumber
              : undefined,
        });
      });
    }

    const icon =
      typeof record.icon === 'string'
        ? record.icon
        : typeof record.appIcon === 'string'
          ? record.appIcon
          : typeof record.iconUrl === 'string'
            ? record.iconUrl
            : typeof record.iconDataUrl === 'string'
              ? record.iconDataUrl
              : null;

    applications.push({
      name,
      appId,
      frontmost: typeof record.frontmost === 'boolean' ? record.frontmost : undefined,
      icon,
      windows,
    });
  });

  return applications;
};

const normalizeBrowserTabs = (value: unknown): BrowserControlTabInfo[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const tabs: BrowserControlTabInfo[] = [];
  value.forEach(item => {
    if (!item || typeof item !== 'object') {
      return;
    }
    const record = item as Record<string, unknown>;
    const rawTabId = record.tabId ?? record.id;
    const tabId =
      typeof rawTabId === 'number' && Number.isFinite(rawTabId)
        ? Math.trunc(rawTabId)
        : typeof rawTabId === 'string' && /^\d+$/.test(rawTabId.trim())
          ? Number(rawTabId.trim())
          : null;
    if (tabId == null) {
      return;
    }
    const rawWindowId = record.windowId ?? record.browserWindowId;
    const windowId =
      typeof rawWindowId === 'number' && Number.isFinite(rawWindowId)
        ? String(Math.trunc(rawWindowId))
        : typeof rawWindowId === 'string' && rawWindowId.trim().length > 0
          ? rawWindowId.trim()
          : undefined;
    const title =
      typeof record.title === 'string' && record.title.trim().length > 0
        ? record.title.trim()
        : 'Browser Tab';
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    const browserName =
      typeof record.browserName === 'string' && record.browserName.trim().length > 0
        ? record.browserName.trim()
        : typeof record.browserAppName === 'string' && record.browserAppName.trim().length > 0
          ? record.browserAppName.trim()
          : typeof record.appName === 'string' && record.appName.trim().length > 0
            ? record.appName.trim()
            : 'Chrome';
    const browserIcon =
      typeof record.browserIcon === 'string'
        ? record.browserIcon
        : typeof record.appIcon === 'string'
          ? record.appIcon
          : typeof record.icon === 'string'
            ? record.icon
            : null;
    const browserAppId =
      typeof record.browserAppId === 'string' && record.browserAppId.trim().length > 0
        ? record.browserAppId.trim()
        : typeof record.appId === 'string' && record.appId.trim().length > 0
          ? record.appId.trim()
          : undefined;
    tabs.push({
      tabId,
      ...(windowId ? { windowId } : {}),
      browserName,
      browserIcon,
      ...(browserAppId ? { browserAppId } : {}),
      title,
      url,
      isActive: typeof record.isActive === 'boolean' ? record.isActive : undefined,
    });
  });
  return tabs;
};

const getToolPayload = (result: { data?: unknown; raw?: unknown }): Record<string, unknown> => {
  const data = result.data;
  if (data && typeof data === 'object') {
    return data as Record<string, unknown>;
  }

  const raw = result.raw;
  if (raw && typeof raw === 'object') {
    const meta = (raw as { _meta?: unknown })._meta;
    if (meta && typeof meta === 'object') {
      const metaRecord = meta as Record<string, unknown>;
      const nestedResult = metaRecord.result;
      if (nestedResult && typeof nestedResult === 'object') {
        return nestedResult as Record<string, unknown>;
      }
      return metaRecord;
    }
  }

  return {};
};

export const AppControlPickerDialog = memo(function AppControlPickerDialog({
  agentId,
  deviceId,
  isOpen,
  onClose,
  onSelectTarget,
  sessionId,
  workspaceId,
}: AppControlPickerDialogProps) {
  const { t } = useTypedTranslation();
  const [applications, setApplications] = useState<AppControlApplicationInfo[]>([]);
  const [browserTabs, setBrowserTabs] = useState<BrowserControlTabInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedApp, setExpandedApp] = useState<string | null>(null);
  const [selectingKey, setSelectingKey] = useState<string | null>(null);
  const browserTabGroups = useMemo(() => {
    const groups = new Map<string, BrowserControlTabInfo[]>();
    browserTabs.forEach(tab => {
      const name = tab.browserName?.trim() || 'Chrome';
      const group = groups.get(name) ?? [];
      group.push(tab);
      groups.set(name, group);
    });
    return Array.from(groups.entries()).map(([name, tabs]) => ({
      name,
      icon: tabs.find(tab => tab.browserIcon)?.browserIcon ?? null,
      tabs,
    }));
  }, [browserTabs]);

  const fetchApplicationsViaDesktopTool = useCallback(async () => {
    const result = await withTimeout(
      p1_desktopTools.desktop({ action: 'list_apps' }, 'UI: List apps for stream app control', {
        agentId: agentId ?? undefined,
        hiddenFromConversation: true,
        sessionId: sessionId ?? undefined,
        source: 'user',
        userHidden: true,
        userInitiated: true,
        workspaceId: workspaceId ?? undefined,
      }),
      7000,
      'Timed out loading applications from the desktop tool.'
    );
    if (!result.success) {
      throw new Error(getReadablePickerError(result.error, t('chat.failedToFetchApps')));
    }
    const data = getToolPayload(result);
    return normalizeApplications(data?.applications ?? data?.apps);
  }, [agentId, sessionId, t, workspaceId]);

  const fetchBrowserTabsViaBrowserTool = useCallback(async () => {
    const result = await withTimeout(
      p1_browserTools.browser(
        { action: 'list_tabs' } as any,
        'UI: List browser tabs for stream app control',
        {
          agentId: agentId ?? undefined,
          hiddenFromConversation: true,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userHidden: true,
          userInitiated: true,
          workspaceId: workspaceId ?? undefined,
        }
      ),
      7000,
      'Timed out loading browser tabs from the browser tool.'
    );
    if (!result.success) {
      throw new Error(getReadablePickerError(result.error, 'Failed to list browser tabs.'));
    }
    const data = getToolPayload(result);
    return normalizeBrowserTabs(data?.tabs);
  }, [agentId, sessionId, workspaceId]);

  const fetchApplicationsViaEndpoint = useCallback(async () => {
    if (shouldUseRemoteRuntimeForPicker()) {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const response = await withTimeout(
            fetchRunningApplications(sessionId, deviceId, workspaceId),
            8000,
            'Timed out loading applications from the remote desktop.'
          );
          const nextApplications = normalizeApplications(
            (response as { applications?: unknown }).applications
          );
          if (nextApplications.length > 0) {
            return nextApplications;
          }
        } catch (remoteError) {
          lastError = remoteError;
        }
        if (attempt < 3) {
          await sleep(700 + attempt * 500);
        }
      }
      console.warn(
        '[AppControlPickerDialog] Remote app list endpoint returned no usable applications.',
        getReadablePickerError(lastError, t('chat.failedToFetchApps'))
      );
      return [];
    }

    const response = await withTimeout(
      fetchRunningApplications(sessionId, deviceId, workspaceId),
      2500,
      'Timed out loading local applications.'
    );
    return normalizeApplications((response as { applications?: unknown }).applications);
  }, [deviceId, sessionId, t, workspaceId]);

  const loadApplications = useCallback(async () => {
    try {
      const nextApplications = await fetchApplicationsViaEndpoint();
      if (nextApplications.length > 0) {
        return { applications: nextApplications, error: null };
      }
    } catch (endpointError) {
      const loadFailureDetail = getReadablePickerError(endpointError, t('chat.failedToFetchApps'));
      console.warn(
        '[AppControlPickerDialog] Runtime app list endpoint failed, using desktop tool fallback:',
        loadFailureDetail
      );
      try {
        const nextApplications = await fetchApplicationsViaDesktopTool();
        return { applications: nextApplications, error: loadFailureDetail };
      } catch (toolError) {
        return {
          applications: [],
          error: getReadablePickerError(toolError, loadFailureDetail),
        };
      }
    }

    try {
      const nextApplications = await fetchApplicationsViaDesktopTool();
      return { applications: nextApplications, error: null };
    } catch (toolError) {
      return {
        applications: [],
        error: getReadablePickerError(toolError, t('chat.failedToFetchApps')),
      };
    }
  }, [fetchApplicationsViaDesktopTool, fetchApplicationsViaEndpoint, t]);

  const loadBrowserTabs = useCallback(async () => {
    try {
      return { browserTabs: await fetchBrowserTabsViaBrowserTool(), error: null };
    } catch (browserToolError) {
      const loadFailureDetail = getReadablePickerError(
        browserToolError,
        'Failed to list browser tabs.'
      );
      console.warn(
        '[AppControlPickerDialog] Browser tool tab list failed, using endpoint fallback:',
        loadFailureDetail
      );
      try {
        const tabsResponse = await withTimeout(
          fetchBrowserTabs(sessionId, deviceId, workspaceId),
          5000,
          'Timed out loading browser tabs.'
        );
        return { browserTabs: normalizeBrowserTabs(tabsResponse.tabs), error: loadFailureDetail };
      } catch (browserError) {
        return {
          browserTabs: [],
          error: getReadablePickerError(browserError, loadFailureDetail),
        };
      }
    }
  }, [deviceId, fetchBrowserTabsViaBrowserTool, sessionId, workspaceId]);

  const fetchApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    setApplications([]);
    setBrowserTabs([]);
    try {
      let nextApplications: AppControlApplicationInfo[] = [];
      let nextBrowserTabs: BrowserControlTabInfo[] = [];
      const loadErrors: string[] = [];

      const applicationsPromise = loadApplications().then(result => {
        nextApplications = result.applications;
        if (result.error) {
          loadErrors.push(result.error);
        }
        setApplications(result.applications);
        const frontmost = result.applications.find(app => app.frontmost);
        setExpandedApp((frontmost ?? result.applications[0])?.appId ?? null);
      });

      const browserTabsPromise = loadBrowserTabs().then(result => {
        nextBrowserTabs = result.browserTabs;
        if (result.error) {
          loadErrors.push(result.error);
        }
        setBrowserTabs(result.browserTabs);
      });

      await Promise.all([applicationsPromise, browserTabsPromise]);

      if (nextApplications.length === 0 && nextBrowserTabs.length === 0 && loadErrors.length > 0) {
        setError(`${t('chat.failedToFetchApps')}: ${loadErrors[0]}`);
      }
    } catch (err) {
      console.error('[AppControlPickerDialog] Failed to fetch applications:', err);
      const detail = getReadablePickerError(err, '').trim();
      setError(detail ? `${t('chat.failedToFetchApps')}: ${detail}` : t('chat.failedToFetchApps'));
    } finally {
      setLoading(false);
    }
  }, [loadApplications, loadBrowserTabs, t]);

  useEffect(() => {
    if (isOpen) {
      void fetchApplications();
    }
  }, [fetchApplications, isOpen]);

  const handleSelect = async (key: string, target: AppControlTarget) => {
    setSelectingKey(key);
    setError(null);
    try {
      await withTimeout(
        Promise.resolve(onSelectTarget(target)),
        15000,
        'Timed out opening app control.'
      );
      onClose();
    } catch (err) {
      console.error('[AppControlPickerDialog] Failed to select app target:', err);
      setError(err instanceof Error ? err.message : 'Failed to open app control.');
    } finally {
      setSelectingKey(null);
    }
  };

  const toggleExpand = (appId: string) => {
    setExpandedApp(prev => (prev === appId ? null : appId));
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Control App" maxWidth="lg">
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-slate-300/80">Choose a desktop surface to control.</p>
          <button
            type="button"
            onClick={() => void fetchApplications()}
            disabled={loading || selectingKey !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700/80 disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            {t('common.action.refresh')}
          </button>
        </div>

        {error ? (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => void handleSelect('desktop', { type: 'desktop' })}
          disabled={selectingKey !== null}
          className="flex w-full items-center gap-3 rounded-lg border border-slate-700/60 bg-slate-800/40 px-4 py-3 text-left transition-colors hover:bg-slate-700/40 disabled:opacity-50"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-700/60">
            {selectingKey === 'desktop' ? (
              <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
            ) : (
              <Monitor className="h-4 w-4 text-sky-300" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-slate-100">Desktop</span>
            <span className="block truncate text-xs text-slate-400">Full desktop control</span>
          </span>
          <MousePointer2 className="h-4 w-4 shrink-0 text-slate-400" />
        </button>

        {loading && applications.length === 0 ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
          </div>
        ) : applications.length === 0 && browserTabs.length === 0 ? (
          <div className="rounded-lg border border-slate-700/60 bg-slate-800/40 px-4 py-8 text-center text-sm text-slate-400">
            <AppWindow className="mx-auto mb-3 h-8 w-8 opacity-50" />
            <p>{t('chat.noVisibleWindowsFound')}</p>
          </div>
        ) : (
          <div className="max-h-[400px] space-y-2 overflow-y-auto pr-1">
            {browserTabGroups.map(group => (
              <div
                key={`browser:${group.name}`}
                className="overflow-hidden rounded-lg border border-slate-700/60 bg-slate-800/40"
              >
                <div className="flex items-center gap-3 border-b border-slate-700/40 px-4 py-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-700/60">
                    {group.icon ? (
                      <img src={group.icon} alt={group.name} className="h-8 w-8 object-contain" />
                    ) : (
                      <Globe2 size={16} className="text-sky-300" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-100">{group.name}</span>
                    <p className="truncate text-xs text-slate-400">
                      {t('chat.windowCount', { count: group.tabs.length })}
                    </p>
                  </div>
                </div>
                <div className="space-y-1 bg-slate-900/40 px-4 py-2">
                  {group.tabs.map(tab => {
                    const tabKey = `browser:${tab.tabId}`;
                    return (
                      <div
                        key={tabKey}
                        className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-slate-700/30"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm text-slate-200">{tab.title}</p>
                          <p className="truncate text-xs text-slate-500">
                            {tab.url || `tab ${tab.tabId}`}
                            {tab.isActive ? (
                              <span className="ml-2 text-sky-400">{t('chat.frontmost')}</span>
                            ) : null}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleSelect(tabKey, { type: 'browser', tab })}
                          disabled={selectingKey !== null}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
                        >
                          {selectingKey === tabKey ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <MousePointer2 size={12} />
                          )}
                          Control
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {applications.map(app => {
              const isExpanded = expandedApp === app.appId;
              const windows = app.windows ?? [];
              const appKey = `app:${app.appId}`;

              return (
                <div
                  key={app.appId}
                  className="overflow-hidden rounded-lg border border-slate-700/60 bg-slate-800/40"
                >
                  <div
                    className="flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-700/40"
                    onClick={() => toggleExpand(app.appId)}
                    aria-expanded={isExpanded}
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-700/60">
                      {app.icon ? (
                        <img src={app.icon} alt={app.name} className="h-8 w-8 object-contain" />
                      ) : (
                        <AppWindow size={16} className="text-sky-300" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-slate-100">{app.name}</span>
                        {app.frontmost ? (
                          <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-sky-300">
                            {t('common.status.active')}
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-slate-400">
                        {windows.length > 0
                          ? t('chat.windowCount', { count: windows.length })
                          : app.appId}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        void handleSelect(appKey, { type: 'app', app });
                      }}
                      disabled={selectingKey !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
                    >
                      {selectingKey === appKey ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <MousePointer2 size={12} />
                      )}
                      Control
                    </button>
                    <ChevronDown
                      size={16}
                      className={`shrink-0 text-slate-400 transition-transform ${
                        isExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </div>

                  {isExpanded ? (
                    <div className="space-y-1 border-t border-slate-700/40 bg-slate-900/40 px-4 py-2">
                      {windows.length > 0 ? (
                        windows.map(window => {
                          const windowKey = `${app.appId}:${window.id}`;
                          return (
                            <div
                              key={window.id}
                              className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-slate-700/30"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm text-slate-200">
                                  {window.title || t('chat.untitledWindow')}
                                </p>
                                <p className="text-xs text-slate-500">
                                  {window.bounds
                                    ? `${window.bounds.width}x${window.bounds.height}`
                                    : t('chat.unknownSize')}
                                  {window.isFrontmost ? (
                                    <span className="ml-2 text-sky-400">{t('chat.frontmost')}</span>
                                  ) : null}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSelect(windowKey, { type: 'app', app, window })
                                }
                                disabled={selectingKey !== null}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
                              >
                                {selectingKey === windowKey ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <MousePointer2 size={12} />
                                )}
                                Control
                              </button>
                            </div>
                          );
                        })
                      ) : (
                        <div className="rounded-lg px-3 py-2 text-sm text-slate-400">
                          No visible windows. Use Control to focus the app directly.
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
});

export const DESKTOP_CONTROL_APP_ID = WELL_KNOWN_APP_IDS.DESKTOP;
