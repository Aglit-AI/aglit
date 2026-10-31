import { mobileNativeRuntimeBridge } from '../../../api/private-native-runtime';

/** Opt-in phone QA stages only. Never retain input contents or routing identifiers. */
export function recordNativeInputStage(stage: string, flags: Record<string, boolean> = {}): void {
  if (typeof window === 'undefined' || (window as any).__AGLIT_NATIVE_INPUT_DIAGNOSTICS__ !== true || !mobileNativeRuntimeBridge()) return;
  const current = (window as any).__aglitRemoteDesktopWebRtcDebugState ?? {};
  const step = `input-${stage}${Object.entries(flags).map(([key, value]) => `-${key}${value ? 1 : 0}`).join('')}`;
  const previous = Array.isArray(current.viewerSteps) ? current.viewerSteps.slice(-19) : [];
  (window as any).__aglitRemoteDesktopWebRtcDebugState = {
    ...current, viewerSteps: [...previous, { ts: Date.now(), step }],
  };
}
