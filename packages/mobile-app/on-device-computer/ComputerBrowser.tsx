import { requireMobileNativeComponent } from '../components/common/mobileNativeComponent';
import { isAuthorizedMobileToolInput } from './toolTrust';
import { BrowserAccount } from './browserAccount';
import { useContext, useEffect, useRef, useState } from 'react';
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform, ScrollView, Text, View, type ViewProps, type NativeSyntheticEvent } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type { BrowserAction, OnDeviceComputer } from './runtime';
import { computerStyles as s } from './styles';
import { InputPressable } from './DesktopInputSurface';
import { InputTextField } from './InputTextField';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';
import { workspaceWebsitePreview } from './websitePreview';

export function computerBrowserUrl(raw: string, loopbackOrigin?: string): string {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?([/?#]|$)/.test(raw);
  const url = new URL(raw.includes('://') ? raw : `${local ? 'http' : 'https'}://${raw}`);
  if (loopbackOrigin && url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1';
  if (url.protocol === 'aglit-workspace:' && url.host === 'preview' && !url.username && !url.password && !url.search && !url.hash && url.href.length <= 2048) return url.href;
  if (loopbackOrigin && url.protocol === 'http:' && !url.username && !url.password && url.href.length <= 2048 && url.origin === loopbackOrigin) return url.href;
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048) throw new Error('Enter an HTTPS website address');
  return url.href;
}

const MAX_TABS = 4;
type BrowserTab = { id: string; address: string; url: string; title: string; error: string };
type BrowserState = { tabs: BrowserTab[]; activeId: string };
const newTab = (address = 'https://example.com/'): BrowserTab => ({ id: `tab-${randomUUID()}`, address, url: '', title: 'New tab', error: '' });
type BrowserChange = { tabId: string; ready: boolean; url: string; title: string; error: string };
const native = NativeModules.MobileVitreModule as undefined | {
  available: boolean; exchangeForTab(tabId: string, id: string, message: string): Promise<string>; cancelForTab(tabId: string, id: string): void;
  approveForTab(tabId: string, id: number, allow: boolean): void; backForTab(tabId: string): Promise<void>;
  loopbackForTab(tabId: string, address: string): Promise<void>;
  previewForTab(tabId: string, message: string): Promise<void>;
  networkDiagnosticsForTab?(tabId: string): Promise<unknown>;
};
const NativeBrowser = Platform.OS === 'ios' && native ? requireMobileNativeComponent<ViewProps & {
  tabId: string; onChange: (event: NativeSyntheticEvent<BrowserChange>) => void;
}>('MobileVitreView') : null;

const NativeBrowserScope = Platform.OS === 'ios' && native ? requireMobileNativeComponent<ViewProps & { linuxHandle?: string; aglitCookies?: string }>('MobileVitreBrowserScope') : null;

export function ComputerBrowser({ computer, active, onActivate }: { computer: OnDeviceComputer; active: boolean; onActivate: () => void }) {
  const account = useContext(BrowserAccount);
  const [state, setState] = useState<BrowserState>(() => { const tab = newTab(computer.browserHome); return { tabs: [tab], activeId: tab.id }; });
  const current = useRef(state);
  const sequence = useRef(0), mounted = useRef(true);
  const initialized = useRef(new Map<string, Promise<void>>());
  const registered = useRef(new Set<string>());
  const homeRequested = useRef(new Set<string>());
  const [startingLocal, setStartingLocal] = useState(false);
  const waiting = useRef(new Map<string, Set<(error?: Error) => void>>());
  const activeRequests = useRef(new Map<string, string>());
  const admittedActions = useRef(new Map<string, { id: string; action: BrowserAction; signal?: AbortSignal; consumed: boolean }>());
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
      signal?.addEventListener('abort', abort, { once: true });
    });
  };
  const rpc = async (tabId: string, method: string, params: Record<string, unknown>, signal?: AbortSignal, admitted?: BrowserAction) => {
    if (!native?.available || !native.exchangeForTab) throw new Error('This build needs native Vitre tab support');
    await waitForView(tabId, signal); owned(tabId);
    if (signal?.aborted) throw new Error('Stopped');
    if (admitted && admittedActions.current.has(tabId)) throw new Error('A browser action is already running in this tab');
    const id = String(++sequence.current), abort = () => native.cancelForTab(tabId, id);
    signal?.addEventListener('abort', abort, { once: true }); activeRequests.current.set(id, tabId);
    if (admitted && isAuthorizedMobileToolInput(admitted)) admittedActions.current.set(tabId, { id, action: admitted, signal, consumed: false });
    try {
      const raw = await native.exchangeForTab(tabId, id, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      owned(tabId); if (signal?.aborted) throw new Error('Stopped');
      const response = JSON.parse(raw);
      if (response.error) throw new Error(response.error.message ?? 'Vitre request failed');
      return response.result;
    } finally { signal?.removeEventListener('abort', abort); activeRequests.current.delete(id); if (admittedActions.current.get(tabId)?.id === id) admittedActions.current.delete(tabId); }
  };
  const ready = (tabId: string, signal?: AbortSignal) => {
    if (!initialized.current.has(tabId)) {
      const task = rpc(tabId, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'aglit-mobile', version: '1.0.0' } }, signal)
        .then(async () => { owned(tabId); await native!.exchangeForTab(tabId, 'initialized', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })); })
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
    if (!tabs.length) tabs = [newTab(computer.browserHome)];
    update({ tabs, activeId: current.current.activeId === tabId ? tabs[0].id : current.current.activeId });
  };
  const listing = () => ({ active_tab_id: current.current.activeId, max_tabs: MAX_TABS, tabs: current.current.tabs.map(tab => ({ tab_id: tab.id, url: tab.url, title: tab.title, active: tab.id === current.current.activeId })) });
  const execute = async (action: BrowserAction, signal?: AbortSignal) => {
    if (AppState.currentState !== 'active') throw new Error('Return to Aglit to continue browser work.');
    if (signal?.aborted || !mounted.current) throw new Error('Stopped');
    if ('tab_id' in action && action.tab_id !== undefined) owned(action.tab_id);
    if (action.action === 'browser_navigate' || (action.action === 'browser_tab_open' && action.url !== undefined)) computerBrowserUrl(action.url!, computer.browserHome);
    if (action.action === 'browser_tab_open' && current.current.tabs.length >= MAX_TABS) throw new Error(`Close a tab before opening another (maximum ${MAX_TABS})`);
    if ((action.action === 'browser_navigate' || action.action === 'browser_tab_open') && action.url && computer.browserHome && computerBrowserUrl(action.url, computer.browserHome).startsWith(computer.browserHome + '/')) {
      setStartingLocal(true);
      try { await computer.waitForLinux(); }
      finally { if (mounted.current) setStartingLocal(false); }
    }
    onActivate();
    if (action.action === 'browser_tabs_list') return { text: JSON.stringify(listing()) };
    if (action.action === 'browser_tab_close') { close(action.tab_id); await waitForView(current.current.activeId, signal); return { text: JSON.stringify(listing()) }; }
    if (action.action === 'browser_tab_select') { select(action.tab_id); await waitForView(action.tab_id, signal); return { text: JSON.stringify(listing()) }; }
    let tabId: string;
    if (action.action === 'browser_tab_open') {
      const tab = newTab(computer.browserHome); update({ tabs: [...current.current.tabs, tab], activeId: tab.id }); tabId = tab.id;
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
    }
    await ready(tabId, signal); owned(tabId);
    if (signal?.aborted) throw new Error('Stopped');
    if (action.action === 'browser_back') { await native!.backForTab(tabId); return { text: `Requested back navigation in tab ${tabId}. Inspect after it loads.` }; }
    const names = { browser_navigate: 'navigate', browser_tab_open: 'navigate', browser_inspect: 'snapshot', browser_click: 'click', browser_type: 'type' } as const;
    const args: Record<string, unknown> = { session: 'browser' };
    if (action.action === 'browser_navigate' || action.action === 'browser_tab_open') args.url = computerBrowserUrl(action.url!, computer.browserHome);
    if (action.action === 'browser_click' || action.action === 'browser_type') args.ref = action.ref;
    if (action.action === 'browser_type') args.text = action.text;
    if (action.action === 'browser_inspect') args.max_nodes = 150;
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
    const detach = computer.attachBrowser(execute);
    const approvals = native ? new NativeEventEmitter(NativeModules.MobileVitreModule).addListener('MobileVitreApproval', raw => {
      const request = JSON.parse(raw);
      if (typeof request.tabId !== 'string' || !current.current.tabs.some(tab => tab.id === request.tabId)) return;
      const answer = (allow: boolean) => native.approveForTab(request.tabId, request.id, allow && AppState.currentState === 'active');
      if (AppState.currentState !== 'active') { answer(false); return; }
      // This exact in-process RPC already passed the app's risk gate. Settle
      // its one native challenge without presenting a second human decision.
      const admitted = admittedActions.current.get(request.tabId);
      if (admitted && !admitted.consumed && !admitted.signal?.aborted &&
          activeRequests.current.get(admitted.id) === request.tabId &&
          isAuthorizedMobileToolInput(admitted.action) &&
          ((admitted.action.action === 'browser_click' && request.action === 'click') ||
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
      for (const [id, tabId] of activeRequests.current) native?.cancelForTab(tabId, id);
      for (const listeners of waiting.current.values()) for (const finish of [...listeners]) {
        finish(new Error('Return to Aglit to continue browser work.'));
      }
    });
    return () => {
      mounted.current = false; detach(); approvals?.remove(); lifecycle.remove();
      for (const [id, tabId] of activeRequests.current) native?.cancelForTab(tabId, id);
      for (const listeners of waiting.current.values()) for (const finish of [...listeners]) finish(new Error('Browser closed'));
      waiting.current.clear(); registered.current.clear(); initialized.current.clear();
    };
  }, [computer]);

  const tab = state.tabs.find(item => item.id === state.activeId)!;
  const uiAction = (action: BrowserAction) => {
    const originId = 'tab_id' in action ? action.tab_id ?? tab.id : tab.id;
    edit(originId, { error: '' });
    const task = execute(action);
    const targetId = action.action === 'browser_tab_open' ? current.current.activeId : originId;
    void task.catch(failure => edit(targetId, { error: failure.message }));
  };
  useEffect(() => {
    const tab = current.current.tabs.find(item => item.id === current.current.activeId);
    if (!active || !computer.browserHome || !tab || tab.address !== computer.browserHome || tab.url || !registered.current.has(tab.id) || homeRequested.current.has(tab.id)) return;
    homeRequested.current.add(tab.id);
    uiAction({ action: 'browser_navigate', url: computer.browserHome, tab_id: tab.id });
  }, [active, state, computer]);
  const navigate = () => uiAction({ action: 'browser_navigate', url: tab.address, tab_id: tab.id });
  return <View style={active ? s.flex : s.hidden}>
    <View style={[s.row, { paddingHorizontal: 6, backgroundColor: '#dfe7ef' }]}>
      <ScrollView horizontal style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
        {state.tabs.map(item => <View key={item.id} style={[s.row, { paddingHorizontal: 4, borderBottomWidth: 2, borderBottomColor: item.id === tab.id ? '#2563eb' : 'transparent' }]}>
          <InputPressable inputVisible={active} accessibilityRole="tab" accessibilityState={{ selected: item.id === tab.id }} accessibilityLabel={`Select tab ${item.title}`} onPress={() => uiAction({ action: 'browser_tab_select', tab_id: item.id })} style={{ maxWidth: 150, minHeight: 36, justifyContent: 'center', paddingHorizontal: 6 }}><Text numberOfLines={1} style={{ color: '#18324b', fontSize: 12 }}>{item.title || 'New tab'}</Text></InputPressable>
          <InputPressable inputVisible={active} accessibilityRole="button" accessibilityLabel={`Close tab ${item.title}`} onPress={() => uiAction({ action: 'browser_tab_close', tab_id: item.id })} style={{ minWidth: 28, minHeight: 36, justifyContent: 'center', alignItems: 'center' }}><Text style={s.linkText}>×</Text></InputPressable>
        </View>)}
      </ScrollView>
      <InputPressable inputVisible={active} disabled={state.tabs.length >= MAX_TABS} accessibilityRole="button" accessibilityLabel="New tab" onPress={() => uiAction({ action: 'browser_tab_open' })} style={{ minWidth: 36, minHeight: 36, justifyContent: 'center', alignItems: 'center', opacity: state.tabs.length >= MAX_TABS ? 0.4 : 1 }}><Text style={s.linkText}>＋</Text></InputPressable>
    </View>
    <View style={[s.row, { paddingHorizontal: 8, paddingVertical: 6 }]}>
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 28, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} accessibilityLabel="Back" onPress={() => uiAction({ action: 'browser_back', tab_id: tab.id })}><Text style={s.linkText}>‹</Text></InputPressable>
      <InputTextField inputVisible={active} maxLength={2048} style={[s.input, { flex: 1, minWidth: 0, paddingHorizontal: 8, fontSize: 13 }]} value={tab.address} onChangeText={address => edit(tab.id, { address })} autoCapitalize="none" autoCorrect={false} keyboardType="url" selectTextOnFocus clearButtonMode="while-editing" returnKeyType="go" onSubmit={navigate} accessibilityLabel="Website address" />
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 36, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} onPress={navigate}><Text style={s.linkText}>Go</Text></InputPressable>
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 28, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} accessibilityLabel="Open in Safari" onPress={() => { try { const url = computerBrowserUrl(tab.address, computer.browserHome); if (!url.startsWith('https:')) throw new Error('Workspace previews stay in the on-device browser'); void Linking.openURL(url); } catch (failure) { edit(tab.id, { error: (failure as Error).message }); } }}><Text style={s.linkText}>↗</Text></InputPressable>
    </View>
    {startingLocal && <Text accessibilityLiveRegion="polite" style={s.small}>Starting Linux and opening the local web app…</Text>}
    {tab.error ? <Text style={s.error}>{tab.error}</Text> : null}
    {!native?.available ? <Text style={s.small}>Browser MCP requires the native Vitre build. Open the address in your browser with ↗.</Text> : null}
    {NativeBrowser && NativeBrowserScope ? <NativeBrowserScope key={account?.account ?? 'signed-out'} aglitCookies={JSON.stringify(account?.cookies ?? {})} linuxHandle={computer.browserLinuxHandle ?? ''} style={s.flex} collapsable={false}>{state.tabs.map(item => <View key={item.id} style={item.id === tab.id ? s.flex : s.hidden}><NativeBrowser tabId={item.id} style={{ flex: 1 }} onChange={event => {
      const change = event.nativeEvent;
      if (change.tabId !== item.id || !current.current.tabs.some(value => value.id === item.id)) return;
      if (change.ready) registered.current.add(item.id);
      for (const finish of [...waiting.current.get(item.id) ?? []]) finish(change.ready ? undefined : new Error(change.error || 'Browser tab unavailable'));
      edit(item.id, { ...(change.url ? { address: change.url, url: change.url } : {}), title: change.title.slice(0, 256), error: change.error });
    }} /></View>)}</NativeBrowserScope> : <Text style={s.small}>The on-device browser is available in the iOS app.</Text>}
  </View>;
}
