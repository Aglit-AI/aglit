import { consumeNativeTaskNotificationTarget, subscribeNativeTaskNotificationTarget } from './taskNotifications';
import { MobileComputerTermsGate } from './MobileComputerTermsGate';
import Svg, { Circle, Path } from 'react-native-svg';
import type { LocalComputerRef } from './computerRegistry';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { createMobileAgentSetup } from './mobileSetup';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, findNodeHandle, Platform, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { ComputerDesktop } from './OnDeviceComputerPage';
import { openLocalHost, type NativeRuntimeDiagnostic } from './localHost';
import { NativeRuntimeWebView } from './NativeRuntimeWebView';
import { DesktopInputSurface, type DesktopInputSurfaceHandle } from './DesktopInputSurface';
import { computerStyles as s } from './styles';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';

type Host = Awaited<ReturnType<typeof openLocalHost>>;

/** Native host shell. Chat, history and tool presentation belong to the shared product App. */
type Props = { sourceUrl: string; onClose(): void; onSignIn?(): void; computerRef?: LocalComputerRef; computers?: MobileComputersBridge; onNamed?(name: string): Promise<void>; onDiagnostic?(event: NativeRuntimeDiagnostic): void };

export function NativeComputerHostPage(props: Props) {
  const [reviewTerms, setReviewTerms] = useState(false);
  return <MobileComputerTermsGate review={reviewTerms} onContinue={() => setReviewTerms(false)}><ReadyNativeComputerHostPage {...props} onReviewTerms={() => setReviewTerms(true)} /></MobileComputerTermsGate>;
}

function ReadyNativeComputerHostPage({ sourceUrl, onClose, onSignIn, onDiagnostic, computerRef, computers, onNamed, onReviewTerms }: Props & { onReviewTerms(): void }) {
  const [taskRoute, setTaskRoute] = useState<string | null>(null);
  useEffect(() => {
    setTaskRoute(null);
    if (!computerRef) return;
    const open = () => { const target = consumeNativeTaskNotificationTarget(computerRef); if (target) { const url = new URL(sourceUrl); url.pathname = '/tasks'; url.searchParams.set('taskId', target.taskId); setTaskRoute(url.toString()); } };
    open(); return subscribeNativeTaskNotificationTarget(open);
  }, [computerRef, sourceUrl]);
  const [host, setHost] = useState<Host | null>(null);
  const [configured, setConfigured] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const desktopView = useRef<View>(null);
  const inputSurface = useRef<DesktopInputSurfaceHandle>(null);
  const editing = useRef(false);
  const surfaceSize = useRef({ width: 0, height: 0 });
  useEffect(() => {
    let cancelled = false, opened: Host | undefined, disposeSetup: (() => void) | undefined;
    setError(''); setConfigured(false);
    linuxPreviewDiagnostic('host-opening');
    void openLocalHost(onDiagnostic, computerRef).then(value => {
      opened = value;
      linuxPreviewDiagnostic('host-opened');
      if (cancelled) { value.bridge.invalidate(); return; }
      editing.current = !value.computer.state().configured;
      const setup = createMobileAgentSetup(value.computer, {
        editing: () => editing.current,
        async saved(name) { if (cancelled) throw new Error('Computer closed'); await onNamed?.(name); editing.current = false; setConfigured(value.computer.state().configured); },
        cancelled() { linuxPreviewDiagnostic('setup-cancelled'); if (!cancelled) { if (value.computer.state().configured) onClose(); else onReviewTerms(); } },
      });
      disposeSetup = setup.dispose;
      const readState = value.bridge.getConnectionState;
      value.bridge.getConnectionState = async () => {
        const state = await readState();
        const result = state.state === 'ready' && (editing.current || !value.computer.state().provider_connected) ? { ...state, state: 'setup' as const } : state;
        return result;
      };
      Object.assign(value.bridge, { setup: setup.adapter });
      setConfigured(value.computer.state().configured);
      setHost(value);
    }).catch(failure => { linuxPreviewDiagnostic('host-open-failed'); if (!cancelled) setError(failure.message); });
    return () => { linuxPreviewDiagnostic('host-disposed'); cancelled = true; disposeSetup?.(); opened?.bridge.invalidate(); opened?.computer.stop(); };
  }, [attempt, computerRef]);
  const showDesktop = desktop;
  const back = () => { if (configured) onClose(); else onReviewTerms(); };
  return <View style={[s.root, { backgroundColor: showDesktop ? '#143448' : fullscreen ? '#000' : '#fff' }]}>
    {showDesktop && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { bottom: '50%', backgroundColor: '#24485e' }]} />}
    <SafeAreaView style={[s.flex, Platform.OS === 'android' && { paddingTop: StatusBar.currentHeight ?? 0 }]}>
    <StatusBar hidden={fullscreen && !showDesktop} barStyle={fullscreen && !showDesktop ? 'light-content' : 'dark-content'} />
    <View style={[s.flex, { overflow: 'hidden' }]}>
    {host ? <>
      {!showDesktop && configured && onSignIn && <View style={{ zIndex: 2, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 16, paddingHorizontal: 20, paddingVertical: 8 }}>
        {onSignIn && <Pressable accessibilityRole="button" accessibilityLabel="Sign in or sign up" testID="mobile-computer-account-button" onPress={onSignIn} style={[s.link, { padding: 8 }]}><Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#111111" strokeWidth={1.7}><Circle cx={12} cy={12} r={9} /><Circle cx={12} cy={9} r={3} /><Path d="M5.5 18.3c.9-3 3-4.3 6.5-4.3s5.6 1.3 6.5 4.3" /></Svg></Pressable>}
      </View>}
      {/* Keep the native computer and its browser attached while the product UI is open. */}
      <View ref={desktopView} collapsable={false} onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        if (surfaceSize.current.width !== width || surfaceSize.current.height !== height) {
          inputSurface.current?.invalidateGeometry();
        }
        surfaceSize.current = { width, height };
        const tag = findNodeHandle(desktopView.current);
        if (tag && width > 0 && height > 0) host.setDesktopSurface({ tag, width, height, input: (input, signal) => inputSurface.current?.dispatch(input, undefined, signal) ?? Promise.resolve(false) });
      }} style={showDesktop ? StyleSheet.absoluteFill : { position: 'absolute', left: 0, top: 0, width: 1280, height: 800 }} pointerEvents={showDesktop ? 'auto' : 'none'} accessibilityElementsHidden={!showDesktop} importantForAccessibility={showDesktop ? 'auto' : 'no-hide-descendants'}>
        <DesktopInputSurface ref={inputSurface} surfaceRef={desktopView} getInputBounds={input => {
          const { width, height } = surfaceSize.current;
          const scale = 'coordinateSystem' in input && input.coordinateSystem === 'viewport' ? Math.min(2, 1024 / Math.max(width, height)) : 1;
          return { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) };
        }}>
        <ComputerDesktop computer={host.computer} onSetup={() => { editing.current = true; setDesktop(false); }} onMinimize={() => setDesktop(false)} onConfigured={() => setDesktop(false)}
          active={showDesktop} onWindowSurface={host.setWindowSurface}
          onClose={() => { if (host.computer.state().configured) setDesktop(false); }} />
        </DesktopInputSurface>
      </View>
      {<View style={showDesktop ? s.hidden : [s.flex, { backgroundColor: '#fff' }]} pointerEvents={showDesktop ? 'none' : 'auto'}>
        <NativeRuntimeWebView onClose={back} active={!showDesktop} onFullscreenChange={setFullscreen} onViewerDiagnostic={onDiagnostic ? stage => onDiagnostic({ operationId: 'viewer', status: 0, error: stage }) : undefined} onDocumentReset={() => { void host.releaseViewers(); }} nativeRuntime={host.bridge} computers={computers} sourceUrl={taskRoute ?? sourceUrl} onOpenComputer={() => { if (!host.computer.state().configured) throw new Error('Finish setup first'); setDesktop(true); }} />
      </View>}
    </> : <View style={[s.content, { flex: 1, justifyContent: 'center', alignItems: 'center' }]}>
      {!error && <ActivityIndicator color="#171717" accessibilityLabel="Opening computer" />}
      <Text style={{ color: '#525252', fontSize: 15, lineHeight: 22, textAlign: 'center' }}>{error ? 'Unable to open computer' : 'Opening your computer…'}</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Retry</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={back}><Text style={[s.linkText, { color: '#171717' }]}>Back</Text></Pressable>
    </View>}
  </View></SafeAreaView></View>;
}
