import type { DesktopWebAuthnViewerControls } from './useDesktopWebAuthnViewer';
import { WEB_AUTHN_APP_GUIDANCE } from './desktopWebAuthnClient';

/** Only actionable setup and active prompts belong here; forwarding failures stay silent. */
export function DesktopWebAuthnPanel({ controls }: { controls: DesktopWebAuthnViewerControls }) {
  const { state } = controls;
  const message = state.message === WEB_AUTHN_APP_GUIDANCE ? WEB_AUTHN_APP_GUIDANCE : (state.phase === 'connecting'
    ? 'Connecting security-key forwarding…'
    : state.phase === 'working' && state.request
      ? `Complete the credential prompt on this device for ${state.request.origin}.`
      : null);
  if (!message) return null;
  return (
    <p role="status" className="absolute bottom-3 left-3 right-3 z-20 rounded-lg bg-slate-950/90 px-3 py-2 text-sm text-white">
      {message}
      {message === WEB_AUTHN_APP_GUIDANCE && (
        <span className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          <a className="underline" href="https://aglit.ai/download" target="_blank" rel="noopener noreferrer">Download desktop app</a>
          <a className="underline" href="https://apps.apple.com/us/app/aglit-ai/id6754395814" target="_blank" rel="noopener noreferrer">iPhone app</a>
          <a className="underline" href="https://play.google.com/store/apps/details?id=ai.aglit.mobile" target="_blank" rel="noopener noreferrer">Android app</a>
        </span>
      )}
    </p>
  );
}
