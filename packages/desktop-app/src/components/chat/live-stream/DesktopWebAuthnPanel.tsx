import { useEffect, useId, useRef } from 'react';
import { KeyRound, X } from 'lucide-react';
import type { DesktopWebAuthnViewerControls } from './useDesktopWebAuthnViewer';

export function DesktopWebAuthnPanel({ controls }: { controls: DesktopWebAuthnViewerControls }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { state, panelOpen, enabled, unavailableReason } = controls;
  const request = state.request;
  const working = state.phase === 'working';
  const nativeViewer = typeof window !== 'undefined' && Boolean((window as unknown as { __AGLIT_NATIVE_WEB_AUTHN__?: unknown }).__AGLIT_NATIVE_WEB_AUTHN__);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (panelOpen && !dialog.open) dialog.showModal();
    if (!panelOpen && dialog.open) dialog.close();
    return () => { if (dialog.open) dialog.close(); };
  }, [panelOpen]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-white/20 bg-slate-950 p-5 text-white shadow-2xl backdrop:bg-black/70"
      onCancel={event => { event.preventDefault(); controls.closePanel(); }}
      onPointerDown={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onKeyUp={event => event.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold">
          <KeyRound className="h-5 w-5 shrink-0" aria-hidden="true" />
          {request ? 'Security keys & passkeys' : 'Security-key forwarding'}
        </h2>
        <button
          type="button"
          onClick={controls.closePanel}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          aria-label={request ? 'Cancel passkey request and close' : 'Close passkey settings'}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {request ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-slate-200">
            {request.operation === 'create' ? 'Create a passkey for this remote website?' : 'Sign in to this remote website with a passkey or security key?'}
          </p>
          <p dir="ltr" className="break-all rounded-lg border border-white/20 bg-white/5 p-3 font-mono text-sm">
            {request.origin}
          </p>
          <p className="text-xs text-slate-300">
            {working ? 'Complete the credential prompt on this device. You can cancel below.' : 'Continue only if you recognize this website and requested this action in the remote desktop.'}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={controls.reject} autoFocus className="rounded-lg border border-white/30 px-3 py-2 text-sm hover:bg-white/10">
              Cancel
            </button>
            <button type="button" disabled={working} onClick={controls.approve} className="rounded-lg bg-blue-500 px-3 py-2 text-sm font-medium text-white hover:bg-blue-400 disabled:opacity-50">
              {working ? 'Waiting for device…' : 'Continue on this device'}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-slate-200">
            With forwarding enabled, choose “Use a passkey” or “Security key” on the website in the remote desktop.
            When its request arrives here, choose “Continue on this device” to open your device’s credential prompt.
          </p>
          {unavailableReason ? <p className="text-sm text-amber-200">{unavailableReason}</p> : null}
          <p role="status" className="text-sm text-slate-300">
            {state.message || (state.phase === 'connecting'
              ? 'Connecting the private passkey channel…'
              : state.phase === 'ready'
                ? 'Waiting for a website request. No security-key prompt is open yet. Disconnecting turns forwarding off.'
                : enabled
                  ? 'Waiting for the private connection…'
                  : 'Forwarding is off. Enable it to receive this stream’s website requests.')}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {enabled ? (
              <button type="button" onClick={() => controls.disable()} className="rounded-lg border border-white/30 px-3 py-2 text-sm hover:bg-white/10">
                Turn off
              </button>
            ) : (
              <button type="button" disabled={Boolean(unavailableReason)} onClick={controls.enable} className="rounded-lg bg-blue-500 px-3 py-2 text-sm font-medium text-white hover:bg-blue-400 disabled:opacity-50">
                Enable for this stream
              </button>
            )}
            <button type="button" onClick={controls.closePanel} className="rounded-lg border border-white/30 px-3 py-2 text-sm hover:bg-white/10">
              Close
            </button>
          </div>
        </div>
      )}

      {nativeViewer ? (
        <p className="mt-4 border-t border-white/15 pt-3 text-xs text-slate-400">
          Your phone’s credential provider must authorize forwarding for the remote website. Any restriction will appear when you continue.
        </p>
      ) : null}
    </dialog>
  );
}
