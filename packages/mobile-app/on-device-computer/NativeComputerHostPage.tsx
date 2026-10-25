import type { LocalComputerRef } from './computerRegistry';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { createMobileAgentSetup } from './mobileSetup';
import { useEffect, useRef, useState } from 'react';
import { AppState, findNodeHandle, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { ComputerDesktop } from './OnDeviceComputerPage';
import { openLocalHost, type NativeRuntimeDiagnostic } from './localHost';
import { NativeRuntimeWebView } from './NativeRuntimeWebView';
import { DesktopInputSurface, type DesktopInputSurfaceHandle } from './DesktopInputSurface';
import { computerStyles as s } from './styles';
import { MOBILE_WEB_SURFACE_BACKGROUND } from '../utils/mobileWebSurface';

type Host = Awaited<ReturnType<typeof openLocalHost>>;

/** Native host shell. Chat, history and tool presentation belong to the shared product App. */
export function NativeComputerHostPage({ sourceUrl, onClose, onDiagnostic, computerRef, computers, onNamed }: { sourceUrl: string; onClose(): void; computerRef?: LocalComputerRef; computers?: MobileComputersBridge; onNamed?(name: string): Promise<void>; onDiagnostic?(event: NativeRuntimeDiagnostic): void }) {
  const [host, setHost] = useState<Host | null>(null);
  const [desktop, setDesktop] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [setupScreen, setSetupScreen] = useState(true);
  const desktopView = useRef<View>(null);
  const inputSurface = useRef<DesktopInputSurfaceHandle>(null);
  const editing = useRef(false);
  const surfaceSize = useRef({ width: 0, height: 0 });
  useEffect(() => {
    let cancelled = false, opened: Host | undefined, disposeSetup: (() => void) | undefined;
    setError('');
    void openLocalHost(onDiagnostic, computerRef).then(value => {
      opened = value;
      if (cancelled) { value.bridge.invalidate(); return; }
      editing.current = !value.computer.state().configured;
      const setup = createMobileAgentSetup(value.computer, {
        editing: () => editing.current,
        async saved(name) { if (cancelled) throw new Error('Computer closed'); await onNamed?.(name); editing.current = false; setConfigured(true); },
        cancelled() { if (!cancelled) onClose(); },
      });
      disposeSetup = setup.dispose;
      const readState = value.bridge.getConnectionState;
      value.bridge.getConnectionState = async () => {
        const state = await readState();
        const result = state.state === 'ready' && (editing.current || !value.computer.state().provider_connected) ? { ...state, state: 'setup' as const } : state;
        if (!cancelled) setSetupScreen(result.state !== 'ready');
        return result;
      };
      Object.assign(value.bridge, { setup: setup.adapter });
      setConfigured(value.computer.state().configured); setHost(value);
    }).catch(failure => { if (!cancelled) setError(failure.message); });
    const lifecycle = AppState.addEventListener('change', state => { if (state !== 'active') opened?.computer.stop(); });
    return () => { cancelled = true; disposeSetup?.(); lifecycle.remove(); opened?.bridge.invalidate(); opened?.computer.stop(); };
  }, [attempt, computerRef]);
  const showDesktop = desktop;
  return <View style={[s.root, { backgroundColor: !host || setupScreen ? '#fff' : showDesktop ? '#143448' : fullscreen ? '#000' : MOBILE_WEB_SURFACE_BACKGROUND }]}>
    {!setupScreen && !fullscreen && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { bottom: '50%', backgroundColor: showDesktop ? '#24485e' : MOBILE_WEB_SURFACE_BACKGROUND }]} />}
    <SafeAreaView style={s.flex}>
    <StatusBar hidden={fullscreen && !showDesktop} barStyle={fullscreen && !showDesktop ? 'light-content' : 'dark-content'} />
    <View style={[s.flex, { overflow: 'hidden' }]}>
    {host ? <>
      {/* Keep the native computer and its browser attached while the product UI is open. */}
      <View ref={desktopView} collapsable={false} onLayout={event => {
        const { width, height } = event.nativeEvent.layout; surfaceSize.current = { width, height };
        const tag = findNodeHandle(desktopView.current);
        if (tag && width > 0 && height > 0) host.setDesktopSurface({ tag, width, height, input: (input, signal) => inputSurface.current?.dispatch(input, undefined, signal) ?? Promise.resolve(false) });
      }} style={showDesktop ? StyleSheet.absoluteFill : { position: 'absolute', left: 0, top: 0, width: 1280, height: 800 }} pointerEvents={showDesktop ? 'auto' : 'none'} accessibilityElementsHidden={!showDesktop} importantForAccessibility={showDesktop ? 'auto' : 'no-hide-descendants'}>
        <DesktopInputSurface ref={inputSurface} surfaceRef={desktopView} getInputBounds={input => {
          const { width, height } = surfaceSize.current;
          const scale = 'coordinateSystem' in input && input.coordinateSystem === 'viewport' ? Math.min(2, 1024 / Math.max(width, height)) : 1;
          return { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) };
        }}>
        <ComputerDesktop computer={host.computer} onSetup={() => { editing.current = true; setDesktop(false); }} onMinimize={() => setDesktop(false)} onConfigured={() => { setConfigured(true); setDesktop(false); }}
          active={showDesktop} onWindowSurface={host.setWindowSurface}
          onClose={() => { if (host.computer.state().configured) setDesktop(false); else onClose(); }} />
        </DesktopInputSurface>
      </View>
      {<View style={showDesktop ? s.hidden : [s.flex, { backgroundColor: '#fff' }]} pointerEvents={showDesktop ? 'none' : 'auto'}>
        <NativeRuntimeWebView active={!showDesktop} onFullscreenChange={setFullscreen} onViewerDiagnostic={onDiagnostic ? stage => onDiagnostic({ operationId: 'viewer', status: 0, error: stage }) : undefined} onDocumentReset={() => { void host.releaseViewers(); }} nativeRuntime={host.bridge} computers={computers} sourceUrl={sourceUrl} onOpenComputer={() => { if (!host.computer.state().configured) throw new Error('Finish setup first'); setDesktop(true); }} />
      </View>}
    </> : <View style={s.content}>
      <Text style={s.title}>{error ? 'Unable to open computer' : 'Opening your computer…'}</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Retry</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={onClose}><Text style={s.linkText}>Back</Text></Pressable>
    </View>}
  </View></SafeAreaView></View>;
}
