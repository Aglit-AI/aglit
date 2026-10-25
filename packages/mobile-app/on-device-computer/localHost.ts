import * as Crypto from 'expo-crypto';
import { OnDeviceComputer } from './runtime';
import { openComputerPersistence, openNativeSessionPersistence } from './persistence';
import { NativeSessionStore, normalizeNativeHarnessEvents } from './sessionStore';
import { createMobileNativeRuntime, nativeRuntimeBase64 } from './nativeRuntime';
import { mobileComputerInstructions } from './provider';
import { validateNativeInput } from './schemaValidation';
import { createMobileNativeStreamRuntime } from './nativeStreamRuntime';
import { createMobileForegroundPublisher, type MobileStreamInput } from './mobileLiveStream';

export type DesktopSurface = { tag: number; width: number; height: number; input(input: MobileStreamInput, signal: AbortSignal): Promise<boolean> }; 

let computer: Promise<OnDeviceComputer> | null = null;
let sessions: Promise<NativeSessionStore> | null = null;
export function getLocalComputer() {
  if (!computer) computer = openComputerPersistence().then(OnDeviceComputer.open).catch(error => { computer = null; throw error; });
  return computer;
}
export type NativeRuntimeDiagnostic = { operationId: string; status: number; error?: string; tool?: string; action?: string };
export async function openLocalHost(report?: (event: NativeRuntimeDiagnostic) => void) {
  const runtime = await getLocalComputer();
  if (!sessions) sessions = (async () => {
    const persistence = await openNativeSessionPersistence();
    return NativeSessionStore.open({
      agentId: persistence.agentId, deviceId: runtime.state().device_id,
      state: () => runtime.state(), persistence, uuid: Crypto.randomUUID,
      runner: ({ threadId }, publish) => runtime.createSessionRunner({
        threadId, instructions: mobileComputerInstructions(runtime.state().assistant_name),
        publish: normalizeNativeHarnessEvents(publish),
      }),
    });
  })().catch(error => { sessions = null; throw error; });
  const store = await sessions;
  let surface: DesktopSurface | null = null;
  const ownedStreamBindings = new Set(['stream-only-device', `stream-only-device-${store.agentId}`]);
  const streams = createMobileNativeStreamRuntime({
    agentId: store.agentId, deviceId: store.deviceId, uuid: Crypto.randomUUID, validate: validateNativeInput,
    assertSession(id) { if (!ownedStreamBindings.has(id)) store.conversation(id); },
    state() { const state = runtime.state(); return { name: state.name, platform: state.platform === 'android' ? 'android' : 'ios', width: surface?.width ?? 0, height: surface?.height ?? 0 }; },
    createPublisher: options => {
      const current = surface;
      if (!current) throw new Error('Wait for the mini desktop to finish layout');
      return createMobileForegroundPublisher({ ...options, source: 'view-render', viewTag: current.tag, configuration: { iceServers: [] },
        onInputRejected: report ? reason => report({ operationId: 'desktopInput:rejected', status: 400, error: reason }) : undefined,
        async onInput(input, signal) { if (surface !== current) throw new Error('Desktop surface changed'); const handled = await current.input(input, signal); if (input.type !== 'move') report?.({ operationId: 'desktopInput:' + input.type, status: handled ? 200 : 400 }); },
      });
    },
    publish: event => store.publishLiveStream(event.sessionId, event.event),
  });
  const base = createMobileNativeRuntime({ computer: runtime, sessions: store, state: () => runtime.state(), validate: validateNativeInput, report });
  let alive = true;
  const bridge = { ...base,
    async openStream(input: Parameters<typeof base.openStream>[0], listener: Parameters<typeof base.openStream>[1]) {
      try { return await base.openStream(input, listener); }
      catch (error) { report?.({ operationId: input.operationId, status: 400, error: error instanceof Error ? error.message : 'Native stream failed' }); throw error; }
    },
    async request(input: Parameters<typeof base.request>[0]) {
      if (alive && runtime.state().configured && streams.handles(input.operationId)) {
        const reply = await streams.request(input);
        report?.({ operationId: input.operationId, status: reply.status, ...(reply.status >= 400 ? { error: (reply.body as { error?: string }).error } : {}) });
        if (reply.status >= 400) console.warn('[mobile-stream]', input.operationId, (reply.body as {error?:string}).error);
        return { status: reply.status, headers: { 'content-type': 'application/json' }, bodyBase64: nativeRuntimeBase64(JSON.stringify(reply.body)) };
      }
      const result = await base.request(input);
      const body = input.body as { params?: { name?: unknown; arguments?: { action?: unknown } } } | undefined;
      const tool = body?.params?.name, action = body?.params?.arguments?.action;
      report?.({ operationId: input.operationId, status: result.status,
        ...(typeof tool === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(tool) ? { tool } : {}),
        ...(typeof action === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(action) ? { action } : {}) });
      return result;
    },
    invalidate() { if (!alive) return; alive = false; base.invalidate(); void streams.invalidate().catch(() => {}); surface = null; },
  };
  return { computer: runtime, bridge, releaseViewers: () => streams.releaseViewers(), setDesktopSurface(value: DesktopSurface) { if (alive) { if (surface?.tag === value.tag && surface.width === value.width && surface.height === value.height) surface.input = value.input; else surface = value; } } };
}
