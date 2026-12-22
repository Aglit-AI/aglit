import { useDevicePalette } from '../styles/devicePalette';
import { buildMobileRemoteChatPath } from '../lib/mobileRemoteRoutes';
import { REMOTE_ROUTE_PATTERNS } from '@aglit-ai/types';
import type { MobileBrowserLinkRequest } from './browserLinks';
import { consumeNativeTaskNotificationTarget, subscribeNativeTaskNotificationTarget } from './taskNotifications';
import { MobileComputerTermsGate } from './MobileComputerTermsGate';
import type { LocalComputerRef } from './computerRegistry';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { createMobileAgentSetup } from './mobileSetup';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, findNodeHandle, Keyboard, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ComputerDesktop } from './OnDeviceComputerPage';
import { computerStorageBinding } from './computerRegistry';
import * as FileSystem from 'expo-file-system/legacy';
import { snapshotMobileDesktopThumbnail } from './mobileCapture';
import { openLocalHost, type NativeRuntimeDiagnostic } from './localHost';
import { NativeRuntimeWebView, type NativeRuntimeWebViewProps } from './NativeRuntimeWebView';
import { DesktopInputSurface, type DesktopInputSurfaceHandle } from './DesktopInputSurface';
import { useComputerStyles } from './styles';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';
import { createDeferredRuntimeBridge, type DeferredRuntimeBridge } from './deferredRuntimeBridge';
import { beginEmployeeOpenTiming, markEmployeeOpen } from './mobileStartupTiming';
import { trackMobileEvent } from '../analytics';

type Host = Awaited<ReturnType<typeof openLocalHost>>;

/** Native host shell. Chat, history and tool presentation belong to the shared product App. */
type Props = { browserLink?: MobileBrowserLinkRequest; onBrowserLinkHandled?(id: number): void; authorized?: boolean; active?: boolean; employeeTool?: import('./employeeTool').MobileEmployeeTool; editRequest?: number; sourceUrl: string; onClose(): void; onSignIn?(): void; computerRef?: LocalComputerRef; computers?: MobileComputersBridge; readVerifiedAsset?: NativeRuntimeWebViewProps['readVerifiedAsset']; onNamed?(name: string): Promise<void>; onDiagnostic?(event: NativeRuntimeDiagnostic): void;
  /** Publishes the open on-device runtime (null when closed) for the Console's local device endpoint. */
  onRuntime?(runtime: Host['bridge'] | null): void };

export function NativeComputerHostPage(props: Props) {
  const [reviewTerms, setReviewTerms] = useState(false);
  return <MobileComputerTermsGate review={reviewTerms} onContinue={() => setReviewTerms(false)} onSignIn={props.onSignIn} onClose={props.onClose}>
    <ReadyNativeComputerHostPage {...props} active={props.active !== false && !reviewTerms} onReviewTerms={() => setReviewTerms(true)} />
  </MobileComputerTermsGate>;
}

function ReadyNativeComputerHostPage({ browserLink, onBrowserLinkHandled, authorized = true, active = true, editRequest = 0, sourceUrl, onClose, onSignIn, onDiagnostic, computerRef, computers, readVerifiedAsset, onNamed, employeeTool, onReviewTerms, onRuntime }: Props & { onReviewTerms(): void }) {
  const palette = useDevicePalette();
  const s = useComputerStyles();
  // Android draws edge to edge: reserve the measured navigation-bar region and move the
  // page above the keyboard, as the authenticated Console page does. iOS uses SafeAreaView.
  const nativeWindow = useWindowDimensions();
  const [frameHeight, setFrameHeight] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(Platform.OS === 'android' && Keyboard.isVisible());
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const androidBottomInset = Platform.OS === 'android' && frameHeight > 0 && !keyboardVisible
    ? Math.max(0, frameHeight - nativeWindow.height) : 0;
  // The computer's taskbar must stay above the navigation bar. Keep the last measured
  // inset while the keyboard is open so its screen is not resized during typing.
  const desktopBottomInset = useRef(0);
  if (!keyboardVisible && frameHeight > 0) desktopBottomInset.current = androidBottomInset;
  const employeeToolRef = useRef(employeeTool);
  employeeToolRef.current = employeeTool;
  const employeeToolProxy = useRef<Props['employeeTool']>(undefined);
  if (employeeTool && !employeeToolProxy.current) employeeToolProxy.current = {
    devicePresentation(deviceId, employeeId, registeredId) {
      return employeeToolRef.current?.devicePresentation?.(deviceId, employeeId, registeredId);
    },
    promptContext(signal) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.promptContext(signal);
    },
    executePipeline(deviceId, body, signal) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.executePipeline(deviceId, body, signal);
    },
    inspectEmployee(deviceId) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.inspectEmployee(deviceId);
    },
    removeRegistration(deviceId) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.removeRegistration(deviceId);
    },
    ssh(input, signal) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.ssh(input, signal);
    },
    reserveTicket(taskId) { return employeeToolRef.current?.reserveTicket?.(taskId) ?? Promise.resolve(null); },
    get description() { return employeeToolRef.current?.description ?? ''; },
    get sharedModels() { return employeeToolRef.current?.sharedModels; },
    get projectSync() {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee communication unavailable');
      return current.projectSync;
    },
    ensureSession(deviceId, signal, interactive, forceRefresh) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.ensureSession(deviceId, signal, interactive, forceRefresh);
    },
    execute(input, signal, metadata, origin) {
      const current = employeeToolRef.current;
      if (!current) throw new Error('Employee account unavailable');
      return current.execute(input, signal, metadata, origin);
    },
  };
  const currentEmployeeTool = employeeTool ? employeeToolProxy.current : undefined;
  const [taskRoute, setTaskRoute] = useState<string | null>(null);
  useEffect(() => {
    setTaskRoute(null);
    if (!computerRef) return;
    const open = () => { const target = consumeNativeTaskNotificationTarget(computerRef); if (target) { const url = new URL(sourceUrl); url.pathname = REMOTE_ROUTE_PATTERNS.tasks; url.searchParams.set('taskId', target.taskId); setTaskRoute(url.toString()); } };
    open(); return subscribeNativeTaskNotificationTarget(open);
  }, [computerRef, sourceUrl]);
  const [host, setHost] = useState<Host | null>(null);
  const [localApproval, setLocalApproval] = useState<{ sessionId: string; id: string; employeeId: string } | null>(null);
  useEffect(() => { setLocalApproval(null); return host?.subscribeLocalToolApproval(value => { if (value) Keyboard.dismiss(); setLocalApproval(value); }); }, [host]);
  const [hostComputer, setHostComputer] = useState<LocalComputerRef | undefined>();
  const runtimeReady = authorized && hostComputer === computerRef;
  // The chat document mounts while this attempt's host opens. Its bridge is
  // bound to this computer ref and waits for the host this attempt opens.
  const [opening, setOpening] = useState<{ computerRef?: LocalComputerRef; deferred: DeferredRuntimeBridge; host: Promise<Host> } | null>(null);
  const chatAuthorized = authorized && Boolean(opening) && opening!.computerRef === computerRef;
  const [configured, setConfigured] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [error, setError] = useState('');
  const [storageNotice, setStorageNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const desktopView = useRef<View>(null);
  const inputSurface = useRef<DesktopInputSurfaceHandle>(null);
  const editing = useRef(false);
  const editDesktop = useRef<boolean | null>(null);
  useEffect(() => {
    if (editRequest) {
      if (editDesktop.current === null) editDesktop.current = desktop;
      setDesktop(false);
    } else if (editDesktop.current !== null) {
      setDesktop(editDesktop.current); editDesktop.current = null;
    }
  }, [editRequest]);
  useEffect(() => {
    if (!active || !desktop || localApproval || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { setDesktop(false); return true; });
    return () => subscription.remove();
  }, [active, desktop, localApproval]);
  const surfaceSize = useRef({ width: 0, height: 0 });
  const hostLifetime = useRef<{
    epoch: number;
    binding?: { attempt: number; authorized: boolean; computerRef?: LocalComputerRef; employeeTool?: Props['employeeTool']; open: typeof openLocalHost };
    dispose?: () => void;
  }>({ epoch: 0 });
  useEffect(() => {
    const lifetime = hostLifetime.current;
    const epoch = ++lifetime.epoch;
    const cleanup = () => queueMicrotask(() => {
      if (lifetime.epoch !== epoch) return;
      lifetime.dispose?.(); lifetime.dispose = undefined;
    });
    const binding = lifetime.binding;
    if (lifetime.dispose && binding?.attempt === attempt && binding.authorized === authorized &&
      binding.computerRef === computerRef && binding.employeeTool === currentEmployeeTool &&
      binding.open === openLocalHost) return cleanup;
    if (lifetime.dispose) linuxPreviewDiagnostic(`host-rebind-ref=${binding?.computerRef !== computerRef};tool=${binding?.employeeTool !== currentEmployeeTool};open=${binding?.open !== openLocalHost};auth=${binding?.authorized !== authorized}`);
    lifetime.dispose?.(); lifetime.dispose = undefined;
    // Fast Refresh preserves this component's refs. Reuse the host only while
    // its implementation is still current; otherwise it retains old voice/tools.
    lifetime.binding = { attempt, authorized, computerRef, employeeTool: currentEmployeeTool, open: openLocalHost };
    if (!authorized) return cleanup;
    let cancelled = false, opened: Host | undefined, disposeSetup: (() => void) | undefined;
    setError(''); setStorageNotice(''); setConfigured(false);
    linuxPreviewDiagnostic('host-opening');
    beginEmployeeOpenTiming();
    const deferred = createDeferredRuntimeBridge();
    let resolveHost!: (value: Host) => void, rejectHost!: (error: Error) => void;
    const hostReady = new Promise<Host>((resolve, reject) => { resolveHost = resolve; rejectHost = reject; });
    void hostReady.catch(() => {});
    setOpening({ computerRef, deferred, host: hostReady });
    void openLocalHost(onDiagnostic, computerRef, currentEmployeeTool).then(value => {
      opened = value;
      linuxPreviewDiagnostic('host-opened');
      markEmployeeOpen('host-opened');
      if (cancelled) { value.bridge.invalidate(); return; }
      editing.current = !value.computer.state().configured;
      const setup = createMobileAgentSetup(value.computer, {
        editing: () => editing.current,
        async saved(name) { if (cancelled) throw new Error('Computer closed'); await onNamed?.(name); editing.current = false; setConfigured(value.computer.state().configured); },
        cancelled() {
          linuxPreviewDiagnostic('setup-cancelled');
          if (cancelled) return;
          if (value.computer.state().configured) onClose();
          else onReviewTerms();
        },
      });
      disposeSetup = setup.dispose;
      const request = value.bridge.request;
      value.bridge.request = async input => {
        const result = await request(input);
        if (input.operationId === 'updateAgentName' && result.status === 200) {
          if (cancelled) throw new Error('Computer closed');
          await onNamed?.(value.computer.state().assistant_name);
        }
        return result;
      };
      const readState = value.bridge.getConnectionState;
      value.bridge.getConnectionState = async () => {
        const state = await readState();
        // A configured computer keeps its chat/history while an account or
        // shared-model discovery reconnects. Invocation still verifies the
        // selected provider; only an explicit setup edit reopens onboarding.
        const result = state.state === 'ready' && editing.current ? { ...state, state: 'setup' as const } : state;
        return result;
      };
      Object.assign(value.bridge, { setup: setup.adapter });
      // A retained native View need not emit onLayout when its host changes.
      // Reattach its measured surface so the replacement can publish/control it.
      const tag = findNodeHandle(desktopView.current);
      const { width, height } = surfaceSize.current;
      if (tag && width > 0 && height > 0) {
        inputSurface.current?.invalidateGeometry();
        value.setDesktopSurface({ tag, width, height,
          input: (input, signal) => inputSurface.current?.dispatch(input, undefined, signal) ?? Promise.resolve(false) });
      }
      setConfigured(value.computer.state().configured);
      setStorageNotice(value.storageRecoveryNotice ?? '');
      setHostComputer(computerRef);
      setHost(value);
      // Bind only after setup and the request/state wrappers are installed.
      deferred.resolve(value.bridge); resolveHost(value);
    }).catch(failure => {
      linuxPreviewDiagnostic('host-open-failed');
      const error = failure instanceof Error ? failure : new Error(String(failure));
      deferred.fail(error); rejectHost(error);
      if (!cancelled) setError(error.message);
    });
    lifetime.dispose = () => { linuxPreviewDiagnostic('host-disposed'); cancelled = true; deferred.revoke(); rejectHost(new Error('Computer closed')); disposeSetup?.(); opened?.bridge.invalidate(); opened?.computer.stop(); };
    return cleanup;
  }, [attempt, authorized, computerRef, currentEmployeeTool, openLocalHost]);
  useEffect(() => {
    // The same bridge object the on-device document uses, including its setup wrappers.
    if (!host || !runtimeReady) return;
    const bridge = host.bridge;
    let published = true;
    const withdraw = () => { if (published) { published = false; onRuntime?.(null); } };
    onRuntime?.(bridge);
    const unsubscribe = bridge.onInvalidated(withdraw);
    return () => { unsubscribe(); withdraw(); };
  }, [host, onRuntime, runtimeReady]);
  // A phone computer never enrolls on the server, so account records cannot show this use.
  // Count it here: setup shown, setup finished, and each open of a computer that is ready.
  const reportedConfigured = useRef<boolean | null>(null);
  useEffect(() => {
    if (!host || !runtimeReady) { reportedConfigured.current = null; return; }
    const previous = reportedConfigured.current;
    if (previous === configured) return;
    reportedConfigured.current = configured;
    void trackMobileEvent(!configured ? 'mini_computer_setup_shown'
      : previous === false ? 'mini_computer_setup_done' : 'mini_computer_opened', { analytics_platform: Platform.OS });
  }, [host, runtimeReady, configured]);
  useEffect(() => { if (browserLink && active && runtimeReady) setDesktop(true); }, [browserLink, active, runtimeReady]);
  useEffect(() => {
    if (!host || !runtimeReady || !computerRef || !active) return;
    let cancelled = false;
    const save = async () => {
      const tag = findNodeHandle(desktopView.current);
      if (!tag || !surfaceSize.current.width) return;
      try {
        const image = await snapshotMobileDesktopThumbnail(tag);
        if (cancelled) return;
        const directory = computerStorageBinding(computerRef).directory;
        await FileSystem.writeAsStringAsync(directory + 'employee-preview.jpg', image.base64, { encoding: FileSystem.EncodingType.Base64 });
      } catch { /* An unavailable native snapshot leaves the wallpaper swatch. */ }
    };
    const timer = setTimeout(() => void save(), 1000);
    const interval = setInterval(() => void save(), 15000);
    return () => { cancelled = true; clearTimeout(timer); clearInterval(interval); };
  }, [host, runtimeReady, computerRef, active, desktop]);
  const showDesktop = desktop && !localApproval;
  const back = () => {
    if (editRequest || configured || error) onClose();
    else onReviewTerms();
  };
  return <View onLayout={event => { const height = event.nativeEvent.layout.height; setFrameHeight(previous => previous === height ? previous : height); }} pointerEvents={host && !runtimeReady ? 'none' : 'auto'} accessibilityElementsHidden={Boolean(host && !runtimeReady)} style={[s.root, host && !runtimeReady && { opacity: 0 }, { backgroundColor: showDesktop ? '#143448' : fullscreen ? '#000' : palette.canvas }]}>
    {showDesktop && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { bottom: '50%', backgroundColor: '#24485e' }]} />}
    <SafeAreaView style={[s.flex, Platform.OS === 'android' && { paddingTop: StatusBar.currentHeight ?? 0, paddingBottom: showDesktop || fullscreen ? 0 : androidBottomInset }]}>
    {active && <StatusBar hidden={fullscreen && !showDesktop} barStyle={fullscreen && !showDesktop || palette.dark ? 'light-content' : 'dark-content'} />}
    <KeyboardAvoidingView style={[s.flex, { overflow: 'hidden' }]} behavior={Platform.OS === 'android' ? 'padding' : undefined} enabled={Platform.OS === 'android' && keyboardVisible && !showDesktop}>
    {host || (opening && chatAuthorized && !error) ? <>
      {host && !!storageNotice && <View style={{ paddingHorizontal: 16, paddingVertical: 10, backgroundColor: palette.raised, flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <Text accessibilityRole="alert" style={{ flex: 1, color: palette.secondary, fontSize: 14, lineHeight: 20 }}>{storageNotice}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss missing saved data notice" onPress={() => { host.dismissStorageRecoveryNotice(); setStorageNotice(''); }}><Text style={{ color: palette.text, fontSize: 14 }}>Dismiss</Text></Pressable>
      </View>}
      {/* Keep the native computer and its browser attached while the product UI is open. */}
      {host && <View ref={desktopView} collapsable={false} onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        if (surfaceSize.current.width !== width || surfaceSize.current.height !== height) {
          inputSurface.current?.invalidateGeometry();
        }
        surfaceSize.current = { width, height };
        const tag = findNodeHandle(desktopView.current);
        if (tag && width > 0 && height > 0) host.setDesktopSurface({ tag, width, height, input: (input, signal) => inputSurface.current?.dispatch(input, undefined, signal) ?? Promise.resolve(false) });
      }} style={showDesktop ? [StyleSheet.absoluteFill, { bottom: desktopBottomInset.current }] : { position: 'absolute', left: 0, top: 0, width: 1280, height: 800 }} pointerEvents={showDesktop ? 'auto' : 'none'} accessibilityElementsHidden={!showDesktop} importantForAccessibility={showDesktop ? 'auto' : 'no-hide-descendants'}>
        <DesktopInputSurface ref={inputSurface} surfaceRef={desktopView} getInputBounds={input => {
          const { width, height } = surfaceSize.current;
          const scale = 'coordinateSystem' in input && input.coordinateSystem === 'viewport' ? Math.min(2, 1024 / Math.max(width, height)) : 1;
          return { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) };
        }}>
        <ComputerDesktop computer={host.computer} browserLink={active && runtimeReady ? browserLink : undefined} onBrowserLinkHandled={onBrowserLinkHandled} onSetup={() => { editing.current = true; setDesktop(false); }} onMinimize={() => setDesktop(false)} onConfigured={() => setDesktop(false)}
          active={active && runtimeReady && showDesktop} onWindowSurface={host.setWindowSurface}
          onClose={() => setDesktop(false)} />
        </DesktopInputSurface>
      </View>}
      {/* Preserve the chat viewport as well as its document while the desktop is open. */}
      {<View collapsable={false} style={[s.flex, { backgroundColor: palette.canvas }, showDesktop && { opacity: 0 }]} pointerEvents={showDesktop ? 'none' : 'auto'} accessibilityElementsHidden={showDesktop} importantForAccessibility={showDesktop ? 'no-hide-descendants' : 'auto'}>
        {opening && <NativeRuntimeWebView authorized={chatAuthorized} onSignIn={onSignIn} agentSettingsRequest={runtimeReady && configured ? editRequest : 0} onClose={back} active={active && runtimeReady && !showDesktop && !localApproval} onFullscreenChange={setFullscreen} onViewerDiagnostic={onDiagnostic ? stage => onDiagnostic({ operationId: 'viewer', status: 0, error: stage }) : undefined} onDocumentReset={() => { void host?.releaseViewers(); }} nativeRuntime={opening.deferred.bridge} computers={computers} readVerifiedAsset={readVerifiedAsset} onProjectSyncRequested={host?.subscribeProjectSync} onGetMemorySharing={chatAuthorized ? async () => (await opening.host).computer.nativeMemorySharingState() : undefined} onPrepareMemorySharing={chatAuthorized ? async enabled => (await opening.host).computer.prepareNativeMemorySharing(enabled) : undefined} sourceUrl={sourceUrl} routeUrl={taskRoute ?? undefined} onOpenComputer={() => { if (!host || !runtimeReady) throw new Error('This computer is still opening'); if (!host.computer.state().configured) throw new Error('Finish setup first'); Keyboard.dismiss(); setDesktop(true); }} />}
      </View>}
      {host && localApproval && <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.canvas }]}>
        <Pressable accessibilityRole="button" style={s.link}
          onPress={() => host.dismissLocalToolApproval(localApproval.id)}>
          <Text style={[s.linkText, { color: palette.link }]}>Cancel action and return to desktop</Text>
        </Pressable>
        <NativeRuntimeWebView key={localApproval.id} authorized={runtimeReady} active={active && runtimeReady}
          nativeRuntime={host.bridge} computers={computers} readVerifiedAsset={readVerifiedAsset} onClose={() => host.dismissLocalToolApproval(localApproval.id)}
          sourceUrl={sourceUrl} routeUrl={new URL(buildMobileRemoteChatPath(localApproval.employeeId, {
            deviceId: host.computer.state().device_id, sessionId: localApproval.sessionId,
          }), sourceUrl).toString()} />
      </View>}
    </> : error ? <View style={[s.content, { flex: 1, justifyContent: 'center', alignItems: 'center' }]}>
      <Text style={{ color: palette.secondary, fontSize: 15, lineHeight: 22, textAlign: 'center' }}>Unable to open computer</Text>
      {!!error && <Text accessibilityRole="alert" style={[s.error, { color: palette.danger }]}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={[s.button, { backgroundColor: palette.action }]} onPress={() => setAttempt(value => value + 1)}><Text style={[s.buttonText, { color: palette.onAction }]}>Retry</Text></Pressable>}
      {onSignIn && <Pressable accessibilityRole="button" style={s.link} onPress={onSignIn}><Text style={[s.linkText, { color: palette.link }]}>Sign in to Aglit</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={back}><Text style={[s.linkText, { color: palette.text }]}>Back</Text></Pressable>
    </View> : null}
  </KeyboardAvoidingView></SafeAreaView></View>;
}
