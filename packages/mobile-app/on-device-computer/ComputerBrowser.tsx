import type { BrowserAccountNativeEvent } from './browserNativeSessionBridge';
import type { MobileBrowserLinkRequest } from './browserLinks';
import { browserDebuggerScript } from './browserDebugging';
import { requireMobileNativeComponent } from '../components/common/mobileNativeComponent';
import { isAuthorizedMobileToolInput } from './toolTrust';
import { BrowserAccount, browserAccountOrigin, DEFAULT_BROWSER_HOME } from './browserAccount';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Keyboard, Linking, NativeEventEmitter, NativeModules, Platform, Share, StyleSheet, Text, View, type ViewProps, type NativeSyntheticEvent } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type { BrowserAction, OnDeviceComputer } from './runtime';
import { useComputerStyles } from './styles';
import { InputPressable } from './DesktopInputSurface';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';
import { workspaceWebsitePreview } from './websitePreview';
import { browserAddressURL, browserLoadError, browserPageTitle, readBrowserSnapshot, savedBrowserURL,
  MAX_BROWSER_TABS, MAX_BROWSER_HISTORY, MAX_BROWSER_BOOKMARKS,
  type BrowserPersistence, type BrowserSnapshot, type BrowserBookmark } from './browserState';
import { BrowserChrome, type BrowserPanel } from './BrowserChrome';
import { canContinueMobileBrowserWork, mobileBrowserExecutionLease } from './backgroundExecution';

export function computerBrowserUrl(raw: string, loopbackOrigin?: string): string {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?([/?#]|$)/.test(raw);
  const url = new URL(raw.includes('://') ? raw : `${local ? 'http' : 'https'}://${raw}`);
  if (loopbackOrigin && url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1';
  // Android's native server and migrated VM bookmarks use this computer's
  // authenticated preview bridge, never an arbitrary phone-loopback service.
  if (loopbackOrigin && Platform.OS === 'android' && NativeModules.MobileLinuxModule?.runtimeKind === 'android-native' &&
      url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password &&
      (url.port === '8000' || (Number(url.port) >= 18976 && Number(url.port) <= 19007))) {
    url.host = new URL(loopbackOrigin).host;
  }
  if (url.protocol === 'aglit-workspace:' && url.host === 'preview' && !url.username && !url.password && !url.search && !url.hash && url.href.length <= 2048) return url.href;
  if (loopbackOrigin && url.protocol === 'http:' && !url.username && !url.password && url.href.length <= 2048 && url.origin === loopbackOrigin) return url.href;
  if ((url.protocol !== 'https:' && !(Platform.OS === 'ios' && url.protocol === 'http:')) || !url.hostname || url.username || url.password) throw new Error(Platform.OS === 'ios' ? 'Enter an HTTP or HTTPS website address' : 'Enter an HTTPS website address');
  return url.href;
}

const MAX_TABS = MAX_BROWSER_TABS;
type BrowserTab = { id: string; address: string; url: string; title: string; error: string;
  restoreURL?: string; loading: boolean; progress: number; canGoBack: boolean; canGoForward: boolean };
type BrowserState = { tabs: BrowserTab[]; activeId: string };
const newTab = (address = ''): BrowserTab => ({ id: `tab-${randomUUID()}`, address, url: '', title: 'New tab', error: '', loading: false, progress: 0, canGoBack: false, canGoForward: false });
type BrowserChange = { tabId: string; ready: boolean; url: string; title: string; error: string;
  loading?: boolean; progress?: number; canGoBack?: boolean; canGoForward?: boolean; finished?: boolean };
const nativeModule = Platform.OS === 'android' ? NativeModules.MobileBrowserModule : NativeModules.MobileVitreModule;
const native = nativeModule as undefined | {
  available: boolean; renderAvailable?: boolean; mcpAvailable?: boolean; persistentProfiles?: boolean;
  accountSessionBridgeAvailable?: boolean;
  replyAccountForTab?(tabId: string, scopeId: string, viewId: string, generation: number, documentId: string, script: string): Promise<void>;
  exchangeForTab?(tabId: string, id: string, message: string): Promise<string>; cancelForTab(tabId: string, id: string): void;
  exchangeForTabWithLease?(tabId: string, id: string, message: string, lease: string): Promise<string>;
  approveForTab(tabId: string, id: number, allow: boolean): void; backForTab(tabId: string): Promise<void>;
  backForTabWithLease?(tabId: string, lease: string): Promise<void>;
  navigateForTab?(tabId: string, address: string): Promise<void>;
  navigationForTab?(tabId: string, operation: 'back' | 'forward' | 'reload' | 'stop'): Promise<void>;
  loopbackForTab(tabId: string, address: string): Promise<void>;
  previewForTab(tabId: string, message: string): Promise<void>;
  networkDiagnosticsForTab?(tabId: string): Promise<unknown>;
};
const NativeBrowser = native ? requireMobileNativeComponent<ViewProps & {
  tabId: string; onChange: (event: NativeSyntheticEvent<BrowserChange>) => void;
  accountBridge?: string; onAccountMessage?: (event: NativeSyntheticEvent<BrowserAccountNativeEvent>) => void;
}>(Platform.OS === 'android' ? 'MobileBrowserView' : 'MobileVitreView') : null;

const NativeBrowserScope = native ? requireMobileNativeComponent<ViewProps & { profileId: string; computerId: string; linuxHandle?: string; aglitOrigin?: string; aglitCookies?: string }>(Platform.OS === 'android' ? 'MobileBrowserScope' : 'MobileVitreBrowserScope') : null;

function AccountBrowserView(props: ViewProps & { tabId: string; onChange(event: NativeSyntheticEvent<BrowserChange>): void }) {
  const account = useContext(BrowserAccount);
  const tab = useMemo(() => native?.accountSessionBridgeAvailable === true && native.replyAccountForTab
    ? account?.sessionBridge?.forTab(props.tabId) : undefined, [account?.sessionBridge, props.tabId]);
  useEffect(() => tab?.retain(), [tab]);
  const configuration = tab?.configuration();
  const onAccountMessage = async (event: NativeSyntheticEvent<BrowserAccountNativeEvent>) => {
    if (!tab || !configuration || !native?.replyAccountForTab) return;
    const message = event.nativeEvent;
    try {
      const script = await tab.handle(message);
      if (script) {
        const scope = JSON.parse(configuration).scope_id;
        const documentId = JSON.parse(message.data).document_id;
        await native.replyAccountForTab(props.tabId, scope, message.view_id, message.page_generation, documentId, script);
      }
    } catch { /* Navigation/account replacement invalidates the original reply destination. */ }
  };
  return NativeBrowser ? <NativeBrowser {...props} accountBridge={configuration} onAccountMessage={onAccountMessage} /> : null;
}

type BrowserProps = { browserLink?: MobileBrowserLinkRequest; onBrowserLinkHandled?(id: number): void; computer: OnDeviceComputer; active: boolean; onActivate: () => void };
export function ComputerBrowser(props: BrowserProps) {
  const s = useComputerStyles();
  const account = useContext(BrowserAccount);
  const key = account?.account ?? 'device-local';
  const [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const target = useMemo(() => ({ computer: props.computer, key, attempt }), [props.computer, key, attempt]);
  const [opened, setOpened] = useState<{ target: typeof target; profile: BrowserPersistence; saved: BrowserSnapshot | null } | null>(null);
  useEffect(() => {
    let cancelled = false; setError('');
    void target.computer.openBrowserProfile(target.key).then(async profile => ({ target, profile, saved: readBrowserSnapshot(await profile.load()) }))
      .then(value => { if (!cancelled) setOpened(value); }).catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [target]);
  if (!opened || opened.target !== target) return <View style={props.active ? s.content : s.hidden}>
    <Text style={s.body}>{error || 'Opening your browser…'}</Text>
    {!!error && <InputPressable inputVisible={props.active} accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Try again</Text></InputPressable>}
  </View>;
  return <ReadyComputerBrowser key={opened.profile.profileId} {...props} profile={opened.profile} saved={opened.saved} />;
}

function ReadyComputerBrowser({ browserLink, onBrowserLinkHandled, computer, active, onActivate, profile, saved }: BrowserProps & { profile: BrowserPersistence; saved: BrowserSnapshot | null }) {
  const s = useComputerStyles();
  const account = useContext(BrowserAccount);
  const [state, setState] = useState<BrowserState>(() => {
    if (saved) return { tabs: saved.tabs.map(item => ({ ...newTab(item.url), id: item.id, title: item.title, restoreURL: item.url })), activeId: saved.activeId };
    const home = (account?.origin && browserAccountOrigin(account.origin)) || new URL(DEFAULT_BROWSER_HOME).origin;
    const tab = { ...newTab(home + '/'), restoreURL: home + '/' }; return { tabs: [tab], activeId: tab.id };
  });
  const [bookmarks, setBookmarks] = useState(saved?.bookmarks ?? []), bookmarksRef = useRef(bookmarks);
  const [history, setHistory] = useState(saved?.history ?? []), historyRef = useRef(history);
  const [storageError, setStorageError] = useState('');
  const [panel, setPanel] = useState<BrowserPanel>(null);
  const [openedView, setOpenedView] = useState(active);
  const lastSaved = useRef(saved ? JSON.stringify(saved) : '');
  const editingAddress = useRef(false);
  const current = useRef(state);
  const accountRef = useRef(account);
  accountRef.current = account;
  const snapshot = (): BrowserSnapshot => ({ version: 1, activeId: current.current.activeId,
    tabs: current.current.tabs.map(tab => ({ id: tab.id, url: savedBrowserURL(tab.url || tab.restoreURL || '') ?? '', title: tab.title.slice(0, 256) })),
    bookmarks: bookmarksRef.current, history: historyRef.current });
  const persist = () => {
    const value = snapshot(), text = JSON.stringify(value);
    if (text === lastSaved.current) return;
    void profile.save(value).then(() => { lastSaved.current = text; if (mounted.current) setStorageError(''); })
      .catch(() => { if (mounted.current) setStorageError('Your browser changes couldn’t be saved.'); });
  };
  useEffect(() => { if (active) setOpenedView(true); }, [active]);
  useEffect(() => { const timer = setTimeout(persist, 300); return () => clearTimeout(timer); }, [state, bookmarks, history, profile]);
  const sequence = useRef(0), mounted = useRef(true);
  const initialized = useRef(new Map<string, Promise<void>>());
  const registered = useRef(new Set<string>());
  const homeRequested = useRef(new Set<string>());
  const [startingLocal, setStartingLocal] = useState(false);
  const waiting = useRef(new Map<string, Set<(error?: Error) => void>>());
  const waitingSignals = useRef(new WeakMap<(error?: Error) => void, AbortSignal | undefined>());
  const activeRequests = useRef(new Map<string, string>());
  const requestSignals = useRef(new Map<string, AbortSignal | undefined>());
  const admittedActions = useRef(new Map<string, { id: string; action: BrowserAction; signal?: AbortSignal; script?: string; consumed: boolean }>());
  const update = (next: BrowserState) => { current.current = next; setState(next); };
  const owned = (id: string) => {
    const tab = current.current.tabs.find(item => item.id === id);
    if (!mounted.current || !tab) throw new Error('Browser tab is closed or belongs to another computer');
    return tab;
  };
  const edit = (id: string, patch: Partial<BrowserTab>) => {
    if (!mounted.current || !current.current.tabs.some(tab => tab.id === id)) return;
    update({ ...current.current, tabs: current.current.tabs.map(tab => tab.id === id ? { ...tab, ...patch } : tab) });
  };
  const waitForView = (id: string, signal?: AbortSignal) => {
    owned(id);
    if (signal?.aborted) return Promise.reject(new Error('Stopped'));
    if (registered.current.has(id)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); waiting.current.get(id)?.delete(finish); error ? reject(error) : resolve(); };
      const abort = () => finish(new Error('Stopped'));
      const timer = setTimeout(() => finish(new Error('Browser tab did not finish opening')), 10000);
      const listeners = waiting.current.get(id) ?? new Set(); listeners.add(finish); waiting.current.set(id, listeners);
      waitingSignals.current.set(finish, signal);
      signal?.addEventListener('abort', abort, { once: true });
    });
  };
  const exchange = (tabId: string, id: string, message: string, signal?: AbortSignal) => {
    const lease = mobileBrowserExecutionLease(signal);
    if (lease && native?.exchangeForTabWithLease) return native.exchangeForTabWithLease(tabId, id, message, lease);
    if (AppState.currentState !== 'active') throw new Error('Return to Aglit to continue browser work.');
    return native!.exchangeForTab!(tabId, id, message);
  };
  const rpc = async (tabId: string, method: string, params: Record<string, unknown>, signal?: AbortSignal, admitted?: BrowserAction, script?: string) => {
    if (!native?.exchangeForTab || native.mcpAvailable === false) throw new Error('Page interaction tools are not available in this browser build');
    await waitForView(tabId, signal); owned(tabId);
    if (signal?.aborted) throw new Error('Stopped');
    if (admitted && admittedActions.current.has(tabId)) throw new Error('A browser action is already running in this tab');
    const id = String(++sequence.current), abort = () => native.cancelForTab(tabId, id);
    signal?.addEventListener('abort', abort, { once: true }); activeRequests.current.set(id, tabId);
    requestSignals.current.set(id, signal);
    if (admitted && isAuthorizedMobileToolInput(admitted)) admittedActions.current.set(tabId, { id, action: admitted, signal, script, consumed: false });
    try {
      const raw = await exchange(tabId, id, JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal);
      owned(tabId); if (signal?.aborted) throw new Error('Stopped');
      const response = JSON.parse(raw);
      if (response.error) throw new Error(response.error.message ?? 'Vitre request failed');
      return response.result;
    } finally { signal?.removeEventListener('abort', abort); activeRequests.current.delete(id); requestSignals.current.delete(id); if (admittedActions.current.get(tabId)?.id === id) admittedActions.current.delete(tabId); }
  };
  const ready = (tabId: string, signal?: AbortSignal) => {
    if (!initialized.current.has(tabId)) {
      const task = rpc(tabId, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'aglit-mobile', version: '1.0.0' } }, signal)
        .then(async () => { owned(tabId); await exchange(tabId, 'initialized', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal); })
        .catch(failure => { initialized.current.delete(tabId); throw failure; });
      initialized.current.set(tabId, task);
    }
    return initialized.current.get(tabId)!;
  };
  const select = (tabId: string) => { owned(tabId); update({ ...current.current, activeId: tabId }); };
  const close = (tabId: string) => {
    owned(tabId);
    for (const [id, target] of activeRequests.current) if (target === tabId) native?.cancelForTab(tabId, id);
    for (const finish of [...waiting.current.get(tabId) ?? []]) finish(new Error('Browser tab closed'));
    waiting.current.delete(tabId); initialized.current.delete(tabId); registered.current.delete(tabId); homeRequested.current.delete(tabId);
    let tabs = current.current.tabs.filter(tab => tab.id !== tabId);
    if (!tabs.length) tabs = [newTab()];
    update({ tabs, activeId: current.current.activeId === tabId ? tabs[0].id : current.current.activeId });
  };
  const listing = () => ({ active_tab_id: current.current.activeId, max_tabs: MAX_TABS, tabs: current.current.tabs.map(tab => ({ tab_id: tab.id, url: tab.url, title: tab.title, active: tab.id === current.current.activeId })) });
  const execute = async (action: BrowserAction, signal?: AbortSignal) => {
    if (AppState.currentState !== 'active' && !canContinueMobileBrowserWork(signal)) throw new Error('Return to Aglit to continue browser work.');
    if (signal?.aborted || !mounted.current) throw new Error('Stopped');
    if ('tab_id' in action && action.tab_id !== undefined) owned(action.tab_id);
    if (action.action === 'browser_navigate' || (action.action === 'browser_tab_open' && action.url !== undefined)) {
      const url = computerBrowserUrl(action.url!, computer.browserHome);
      if (isAuthorizedMobileToolInput(action) && url.length > 2048) throw new Error('Browser tool addresses are limited to 2048 characters');
    }
    if (action.action === 'browser_tab_open' && current.current.tabs.length >= MAX_TABS) throw new Error(`Close a tab before opening another (maximum ${MAX_TABS})`);
    if ((action.action === 'browser_navigate' || action.action === 'browser_tab_open') && action.url && computer.browserHome && computerBrowserUrl(action.url, computer.browserHome).startsWith(computer.browserHome + '/')) {
      setStartingLocal(true);
      try {
        // Android's HTTP preflight times out after one second and repeatedly
        // spawns namespace relays on a slow guest. Wait on the existing private
        // guest channel, then let the owned WebView perform one real navigation.
        // The native browser still checks the live handle, owner and origin.
        if (Platform.OS === 'android') await computer.workspace.list('/home/mobile');
        else await computer.waitForLinux();
      }
      finally { if (mounted.current) setStartingLocal(false); }
    }
    onActivate();
    if (action.action !== 'browser_tabs_list') setPanel(null);
    if (action.action === 'browser_tabs_list') return { text: JSON.stringify(listing()) };
    if (action.action === 'browser_tab_close') { close(action.tab_id); await waitForView(current.current.activeId, signal); return { text: JSON.stringify(listing()) }; }
    if (action.action === 'browser_tab_select') { select(action.tab_id); await waitForView(action.tab_id, signal); return { text: JSON.stringify(listing()) }; }
    let tabId: string;
    if (action.action === 'browser_tab_open') {
      const tab = newTab(); update({ tabs: [...current.current.tabs, tab], activeId: tab.id }); tabId = tab.id;
      if (!action.url) { await waitForView(tabId, signal); return { text: JSON.stringify(listing()) }; }
    } else { tabId = action.tab_id ?? current.current.activeId; select(tabId); }
    owned(tabId);
    if (action.action === 'browser_navigate' || action.action === 'browser_tab_open') {
      const address = action.url!;
      const url = computerBrowserUrl(address, computer.browserHome);
      if (computer.browserHome && new URL(url).origin === computer.browserHome) {
        if (!native?.loopbackForTab) throw new Error('This build needs native local web previews');
        await waitForView(tabId, signal);
        linuxPreviewDiagnostic('browser-loopback-requested');
        await native.loopbackForTab(tabId, url);
        linuxPreviewDiagnostic('browser-loopback-loaded');
        owned(tabId); if (signal?.aborted) throw new Error('Stopped');
        edit(tabId, { address: url });
        return { text: `Opened ${url} in tab ${tabId}. Inspect after the page loads.` };
      }
      const preview = await workspaceWebsitePreview(computer.workspace, address);
      if (preview) {
        if (!native?.previewForTab) throw new Error('This build needs native workspace website previews');
        await waitForView(tabId, signal);
        await native.previewForTab(tabId, JSON.stringify({ root: preview.root, entry: preview.entry, files: preview.files }));
        owned(tabId); if (signal?.aborted) throw new Error('Stopped');
        edit(tabId, { address: preview.url });
        return { text: `Opened ${preview.url} in tab ${tabId}. Inspect after the page loads. Reopen after saving updates.`, path: `${preview.root}/${preview.entry}` };
      }
      if (native?.navigateForTab && !isAuthorizedMobileToolInput(action)) {
        await waitForView(tabId, signal); owned(tabId);
        if (signal?.aborted) throw new Error('Stopped');
        edit(tabId, { address: url, restoreURL: url, loading: true, error: '' });
        await native.navigateForTab(tabId, url);
        owned(tabId); if (signal?.aborted) throw new Error('Stopped');
        return { text: `Opened ${url} in tab ${tabId}. Inspect after the page loads.` };
      }
    }
    if (['browser_inspect', 'browser_click', 'browser_type'].includes(action.action)) {
      const page = owned(tabId);
      if (page.error) throw new Error('This page could not be loaded: ' + page.error);
      if (page.loading) throw new Error('This page is still loading. Inspect it after it finishes.');
    }
    await ready(tabId, signal); owned(tabId);
    if (signal?.aborted) throw new Error('Stopped');
    if (action.action === 'browser_capabilities') {
      const catalog = await rpc(tabId, 'tools/list', {}, signal);
      const enabled = new Set((catalog.tools ?? []).map((tool: { name: string }) => tool.name));
      return { text: JSON.stringify({ tab_id: tabId, engine: Platform.OS === 'ios' ? 'WebKit' : 'Android System WebView',
        native_tools: [...enabled], wait_for: enabled.has('wait_for'), privileged_debugger: enabled.has('evaluate'),
        execution: {
          foreground_start_required: true,
          can_continue_in_background_now: canContinueMobileBrowserWork(signal),
          ios_continued_grant_api: Platform.OS === 'ios' ? typeof NativeModules.MobileComputerExecutionModule?.getState === 'function' && typeof native?.exchangeForTabWithLease === 'function' : undefined,
          fresh_approval_requires_foreground: true,
          protected_data_loss_interrupts: Platform.OS === 'ios' ? true : undefined,
          os_may_end_execution: true,
        },
        available_debug_actions: enabled.has('evaluate') ? ['browser_evaluate', 'browser_debug_console', 'browser_debug_network', 'browser_debug_frames', 'browser_debug_scripts', 'browser_script_source'] : [],
        javascript: enabled.has('evaluate') ? 'One JavaScript expression; use an IIFE for statements. Page timers/Promises can stall in background. Effects may outlive cancellation; never automatically replay an unknown outcome' : 'Unavailable in this native build',
        console: 'Bounded page console/errors from first debugger call; objects summarized, earlier events unavailable',
        network: 'Page fetch/XHR metadata after first debugger call plus resource timing; no bodies/headers/workers/WebSockets',
        scripts: 'DOM scripts; inline text or re-fetched same-origin source, not executed bytecode',
        frames: 'Same-origin frame evaluation; cross-origin metadata only; frame eval may be restricted by page CSP',
        breakpoints: false, stepping: false, native_devtools_protocol: false,
        security: 'Privileged page execution is enabled by default. No protected-field sandbox. Task/tab authority and approval policy still apply.' }) };
    }
    if (action.action === 'browser_evaluate' || action.action === 'browser_script_source' ||
        action.action === 'browser_debug_console' || action.action === 'browser_debug_network' ||
        action.action === 'browser_debug_frames' || action.action === 'browser_debug_scripts') {
      const script = browserDebuggerScript(action);
      let result;
      try {
        result = await rpc(tabId, 'tools/call', { name: 'evaluate', arguments: { session: 'browser', script } }, signal, action, script);
        if (result.isError) throw new Error((result.content ?? []).filter((item: { type: string }) => item.type === 'text').map((item: { text: string }) => item.text).join('\n'));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Browser evaluation failed';
        if (/timed?\s*out|timeout|did not settle|deadline|cancel|interrupt|expir|stopped/i.test(message)) {
          throw new Error(`${message.replace(/[.!?]\s*$/, '')}. Browser evaluation outcome is unknown: submitted JavaScript may have changed the page or may finish later. Inspect the current page before deciding what to do. Do not automatically repeat the evaluation.`);
        }
        throw error;
      }
      const text = (result.content ?? []).filter((item: { type: string }) => item.type === 'text').map((item: { text: string }) => item.text).join('\n');
      if (text.length > 100000) throw new Error('Debugger output exceeded the response limit; request a smaller page.');
      return { text: `Tab ${tabId} — untrusted privileged debugger result\n${text}` };
    }
    if (action.action === 'browser_back') {
      const lease = mobileBrowserExecutionLease(signal);
      if (Platform.OS === 'ios' && lease && native!.backForTabWithLease) await native!.backForTabWithLease(tabId, lease);
      else await native!.backForTab(tabId);
      return { text: `Requested back navigation in tab ${tabId}. Inspect after it loads.` };
    }
    const names = { browser_navigate: 'navigate', browser_tab_open: 'navigate', browser_inspect: 'snapshot', browser_click: 'click', browser_type: 'type', browser_wait_for: 'wait_for' } as const;
    const args: Record<string, unknown> = { session: 'browser' };
    if (action.action === 'browser_navigate' || action.action === 'browser_tab_open') args.url = computerBrowserUrl(action.url!, computer.browserHome);
    if (action.action === 'browser_click' || action.action === 'browser_type') args.ref = action.ref;
    if (action.action === 'browser_type') args.text = action.text;
    if (action.action === 'browser_inspect') args.max_nodes = 150;
    if (action.action === 'browser_wait_for') { args.css = action.css; args.timeout_ms = action.timeout_ms ?? 10000; }
    const result = await rpc(tabId, 'tools/call', { name: names[action.action], arguments: args }, signal, action.action === 'browser_click' || action.action === 'browser_type' ? action : undefined);
    const text = (result.content ?? []).filter((item: { type: string }) => item.type === 'text').map((item: { text: string }) => item.text).join('\n');
    if (result.isError) throw new Error(text);
    if (action.action === 'browser_inspect' && native?.networkDiagnosticsForTab) {
      let diagnostics: unknown;
      try { diagnostics = await native.networkDiagnosticsForTab(tabId); }
      catch { diagnostics = { unavailable: true }; }
      owned(tabId); if (signal?.aborted) throw new Error('Stopped');
      return { text: `Tab ${tabId}\n${text}\nNetwork diagnostics (untrusted page observations):\n${JSON.stringify(diagnostics)}` };
    }
    return { text: `Tab ${tabId}\n${text}` };
  };
  useEffect(() => {
    mounted.current = true;
    const detach = computer.attachBrowser(execute, () => {
      const tab = current.current.tabs.find(item => item.id === current.current.activeId);
      return tab?.url || undefined;
    }, url => {
      const tab = current.current.tabs.find(item => item.id === current.current.activeId);
      if (!tab || tab.url !== url || !native?.accountSessionBridgeAvailable || !native.replyAccountForTab) return;
      const bridge = accountRef.current?.sessionBridge;
      if (!bridge) return;
      return Promise.resolve(bridge.forTab(tab.id).captureVideo(url,
        (scope, view, generation, document, script) => native.replyAccountForTab!(tab.id, scope, view, generation, document, script)));
    });
    const approvals = native?.exchangeForTab && native.mcpAvailable !== false ? new NativeEventEmitter(nativeModule).addListener('MobileVitreApproval', raw => {
      const request = JSON.parse(raw);
      if (typeof request.tabId !== 'string' || !current.current.tabs.some(tab => tab.id === request.tabId)) return;
      // This exact in-process RPC already passed the app's risk gate. Settle
      // its one native challenge without presenting a second human decision.
      const admitted = admittedActions.current.get(request.tabId);
      const allowedState = () => AppState.currentState === 'active' || canContinueMobileBrowserWork(admitted?.signal);
      const answer = (allow: boolean) => native.approveForTab(request.tabId, request.id, allow && allowedState());
      if (!allowedState()) { answer(false); return; }
      if (admitted && !admitted.consumed && !admitted.signal?.aborted &&
          (!native.exchangeForTabWithLease || request.callId === admitted.id) &&
          activeRequests.current.get(admitted.id) === request.tabId &&
          isAuthorizedMobileToolInput(admitted.action) &&
          ((request.action === 'evaluate' && admitted.script !== undefined && request.script === admitted.script) ||
           (admitted.action.action === 'browser_click' && request.action === 'click') ||
           (admitted.action.action === 'browser_type' && ['type', 'input'].includes(request.action) &&
            request.text === admitted.action.text.slice(0, 240)))) {
        admitted.consumed = true;
        answer(true); return;
      }
      // Unmatched, expired or repeated challenges cannot acquire authority by
      // opening a second dialog. The original app decision owns this action.
      answer(false);
    }) : null;
    const lifecycle = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      persist();
      for (const [id, tabId] of activeRequests.current) {
        if (!canContinueMobileBrowserWork(requestSignals.current.get(id))) native?.cancelForTab(tabId, id);
      }
      for (const listeners of waiting.current.values()) for (const finish of [...listeners]) {
        if (!canContinueMobileBrowserWork(waitingSignals.current.get(finish))) finish(new Error('Return to Aglit to continue browser work.'));
      }
    });
    return () => {
      persist();
      mounted.current = false; detach(); approvals?.remove(); lifecycle.remove();
      for (const [id, tabId] of activeRequests.current) native?.cancelForTab(tabId, id);
      for (const listeners of waiting.current.values()) for (const finish of [...listeners]) finish(new Error('Browser closed'));
      waiting.current.clear(); registered.current.clear(); initialized.current.clear();
    };
  }, [computer]);

  const tab = state.tabs.find(item => item.id === state.activeId)!;
  const uiAction = (action: BrowserAction) => {
    const originId = 'tab_id' in action ? action.tab_id ?? tab.id : tab.id;
    if (action.action === 'browser_navigate') edit(originId, { error: '' });
    const task = execute(action);
    const targetId = action.action === 'browser_tab_open' ? current.current.activeId : originId;
    void task.catch(failure => edit(targetId, { error: failure.message, loading: false }));
  };
  useEffect(() => {
    const item = current.current.tabs.find(value => value.id === current.current.activeId);
    if (!active || !item?.restoreURL || item.url || !registered.current.has(item.id) || homeRequested.current.has(item.id)) return;
    homeRequested.current.add(item.id);
    uiAction({ action: 'browser_navigate', url: item.restoreURL, tab_id: item.id });
  }, [active, state, computer]);
  const open = (url: string) => { Keyboard.dismiss(); uiAction({ action: 'browser_navigate', url, tab_id: tab.id }); };
  const handledBrowserLink = useRef<number | null>(null);
  useEffect(() => {
    if (!browserLink || handledBrowserLink.current === browserLink.id) return;
    handledBrowserLink.current = browserLink.id;
    // OS-delivered links are direct user navigation, never model/tool admission.
    void execute({ action: 'browser_tab_open', url: browserLink.url })
      .catch(failure => { if (mounted.current) Alert.alert('Couldn’t open website', failure.message); })
      .finally(() => onBrowserLinkHandled?.(browserLink.id));
  }, [browserLink]);
  const navigate = () => {
    try { open(browserAddressURL(tab.address, value => computerBrowserUrl(value, computer.browserHome))); }
    catch (failure) { edit(tab.id, { error: (failure as Error).message }); }
  };
  const navigation = (operation: 'back' | 'forward' | 'reload' | 'stop') => {
    setPanel(null);
    if (operation === 'reload' && (tab.error || tab.url.startsWith('aglit-workspace:'))) { open(tab.restoreURL || tab.address); return; }
    if (!native?.navigationForTab) { if (operation === 'back') uiAction({ action: 'browser_back', tab_id: tab.id }); return; }
    void native.navigationForTab(tab.id, operation).catch(failure => edit(tab.id, { error: failure.message }));
  };
  const bookmarkURL = savedBrowserURL(tab.url || tab.restoreURL || '');
  const updateBookmarks = (next: BrowserBookmark[]) => { bookmarksRef.current = next; setBookmarks(next); };
  const toggleBookmark = () => {
    if (!bookmarkURL) { Alert.alert('Open a website first', 'This page can’t be saved as a bookmark.'); return; }
    if (bookmarksRef.current.some(item => item.url === bookmarkURL)) updateBookmarks(bookmarksRef.current.filter(item => item.url !== bookmarkURL));
    else if (bookmarksRef.current.length >= MAX_BROWSER_BOOKMARKS) Alert.alert('Bookmarks are full', `Remove a bookmark before saving another (${MAX_BROWSER_BOOKMARKS} max).`);
    else updateBookmarks([{ url: bookmarkURL, title: browserPageTitle(bookmarkURL, tab.title) }, ...bookmarksRef.current]);
  };
  const share = () => {
    try {
      const url = computerBrowserUrl(tab.url || tab.address, computer.browserHome);
      if (!url.startsWith('https:')) return;
      void Share.share(Platform.OS === 'ios' ? { url } : { message: url }).catch(() => {});
    } catch {}
  };
  const external = () => {
    try {
      const url = computerBrowserUrl(tab.url || tab.address, computer.browserHome);
      if (!url.startsWith('https:')) throw new Error('Local pages stay in this computer’s browser');
      void Linking.openURL(url).catch(failure => Alert.alert('Couldn’t open browser', failure.message));
    } catch (failure) { Alert.alert('Couldn’t open browser', (failure as Error).message); }
  };
  const change = (id: string, value: BrowserChange) => {
    if (value.tabId !== id || !current.current.tabs.some(item => item.id === id)) return;
    if (value.ready) registered.current.add(id); else registered.current.delete(id);
    for (const finish of [...waiting.current.get(id) ?? []]) finish(value.ready ? undefined : new Error(value.error || 'Browser tab unavailable'));
    edit(id, { ...(value.url ? { url: value.url, ...(!(editingAddress.current && current.current.activeId === id) ? { address: value.url } : {}) } : {}),
      title: value.title.slice(0, 256), error: value.error, loading: value.loading ?? false,
      progress: Math.max(0, Math.min(1, value.progress ?? 0)), canGoBack: value.canGoBack ?? false, canGoForward: value.canGoForward ?? false });
    const url = savedBrowserURL(value.url);
    if (value.finished && !value.error && url?.startsWith('https:')) {
      const next = [{ url, title: browserPageTitle(url, value.title), visitedAt: Date.now() }, ...historyRef.current.filter(item => item.url !== url)].slice(0, MAX_BROWSER_HISTORY);
      historyRef.current = next; setHistory(next);
    }
  };
  return <View collapsable={false} style={[s.flex, !active && { ...StyleSheet.absoluteFillObject, opacity: 0 }]} pointerEvents={active ? 'auto' : 'none'} accessibilityElementsHidden={!active} importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}>
    <BrowserChrome active={active} address={tab.address} title={tab.title} loading={tab.loading} progress={tab.progress}
      canGoBack={tab.canGoBack} canGoForward={tab.canGoForward} controlsAvailable={Boolean(native?.navigationForTab)}
      bookmarked={Boolean(bookmarkURL && bookmarks.some(item => item.url === bookmarkURL))}
      tabs={state.tabs} activeId={tab.id} maxTabs={MAX_TABS} bookmarks={bookmarks} history={history}
      panel={panel} onPanelChange={setPanel} onAddress={address => edit(tab.id, { address })} onAddressFocus={focused => { editingAddress.current = focused; }}
      onGo={navigate} onNavigation={navigation} onNewTab={() => uiAction({ action: 'browser_tab_open' })}
      onSelectTab={id => uiAction({ action: 'browser_tab_select', tab_id: id })} onCloseTab={id => uiAction({ action: 'browser_tab_close', tab_id: id })}
      onOpen={open} onBookmark={toggleBookmark} onRemoveBookmark={url => updateBookmarks(bookmarksRef.current.filter(item => item.url !== url))}
      onShare={share} onExternal={external} onClearHistory={() => Alert.alert('Clear browsing history?', 'Bookmarks and website sign-ins will be kept.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Clear history', style: 'destructive', onPress: () => { historyRef.current = []; setHistory([]); } },
      ])}
      storageError={storageError} onRetrySave={() => { lastSaved.current = ''; persist(); }}
      empty={!tab.url && !tab.loading && !tab.error} error={tab.error ? browserLoadError(tab.error) : undefined}>
      {startingLocal && <Text accessibilityLiveRegion="polite" style={s.small}>Opening your local page…</Text>}
      {openedView && NativeBrowser && NativeBrowserScope ? <NativeBrowserScope key={profile.profileId} profileId={profile.profileId} computerId={computer.state().device_id}
        aglitOrigin={account?.origin ? browserAccountOrigin(account.origin) ?? '' : ''} aglitCookies={JSON.stringify(account?.cookies ?? {})} linuxHandle={computer.browserLinuxHandle ?? ''} style={s.flex} collapsable={false}>
        {state.tabs.map(item => <View key={item.id} collapsable={false} style={[s.flex, item.id !== tab.id && { ...StyleSheet.absoluteFillObject, opacity: 0 }]} pointerEvents={item.id === tab.id ? 'auto' : 'none'} accessibilityElementsHidden={item.id !== tab.id} importantForAccessibility={item.id === tab.id ? 'auto' : 'no-hide-descendants'}>
          <AccountBrowserView tabId={item.id} style={s.flex} onChange={event => change(item.id, event.nativeEvent)} />
        </View>)}
      </NativeBrowserScope> : openedView ? <Text style={s.body}>Update Aglit to open websites in this browser.</Text> : null}
    </BrowserChrome>
  </View>;
}
