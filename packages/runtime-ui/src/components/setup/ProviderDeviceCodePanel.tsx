import { copyToClipboard, truncateUrl } from '@/utils/urlUtils';

import type { Provider } from '@aglit-ai/types';

type ProviderDeviceCodePanelProps = {
  provider: Provider | null;
  deviceCode: string | null;
  verificationUrl: string | null;
};

export function ProviderDeviceCodePanel({
  provider,
  deviceCode,
  verificationUrl,
}: ProviderDeviceCodePanelProps) {
  if (provider !== 'copilot' || (!deviceCode && !verificationUrl)) {
    return null;
  }

  const openVerificationUrl = () => {
    if (!verificationUrl) {
      return;
    }

    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(verificationUrl).catch(() => {});
      return;
    }

    window.open(verificationUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="rounded-md border border-cyan-400/30 bg-cyan-500/10 px-3 py-3 text-[11px] text-cyan-50">
      <div className="space-y-1">
        <div className="font-semibold text-cyan-100">GitHub Copilot verification code</div>
        <p className="text-cyan-50/80">
          GitHub is using device login. Enter this code in the browser page to finish sign-in.
        </p>
      </div>
      {deviceCode && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <code className="rounded-md border border-cyan-300/40 bg-slate-950/70 px-3 py-2 font-mono text-sm font-semibold tracking-[0.3em] text-cyan-100">
            {deviceCode}
          </code>
          <button
            type="button"
            onClick={() => void copyToClipboard(deviceCode)}
            className="rounded-md border border-cyan-300/30 px-2 py-1 text-[11px] font-semibold text-cyan-100 transition hover:bg-cyan-400/10"
          >
            Copy code
          </button>
        </div>
      )}
      {verificationUrl && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-cyan-50/80">
          <span className="font-medium">Verification page</span>
          <code className="rounded bg-slate-950/50 px-2 py-1 text-[10px] text-cyan-50/90">
            {truncateUrl(verificationUrl, 48)}
          </code>
          <button
            type="button"
            onClick={openVerificationUrl}
            className="rounded-md border border-cyan-300/30 px-2 py-1 text-[11px] font-semibold text-cyan-100 transition hover:bg-cyan-400/10"
          >
            Open page
          </button>
        </div>
      )}
    </div>
  );
}
