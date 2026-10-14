import type { DesktopWebAuthnViewerControls } from './useDesktopWebAuthnViewer';

/** Inline connection feedback only; credential approval belongs to the browser/provider. */
export function DesktopWebAuthnPanel({ controls }: { controls: DesktopWebAuthnViewerControls }) {
  const { state } = controls;
  const message = state.message || (state.phase === 'connecting'
    ? 'Connecting security-key forwarding…'
    : state.phase === 'working' && state.request
      ? `Complete the credential prompt on this device for ${state.request.origin}.`
      : null);
  if (!message) return null;
  return (
    <p role="status" className="pointer-events-none absolute bottom-3 left-3 right-3 z-20 rounded-lg bg-slate-950/90 px-3 py-2 text-sm text-white">
      {message}
    </p>
  );
}
