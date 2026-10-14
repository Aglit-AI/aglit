import { customerDownloadCaption, type CustomerDownloadState } from '../hooks/useCustomerDownload';

type CustomerDownloadButtonProps = {
  state: CustomerDownloadState;
  className?: string;
};

/** Reuse the same admitted download in every navigation or home-page CTA. */
export function CustomerDownloadButton({ state, className }: CustomerDownloadButtonProps) {
  if (state.kind === 'ready') {
    return <a href={state.url} download={state.installer.fileName} className={className}
      aria-label={`Download for ${state.installer.platform === 'windows' ? 'Windows' : 'Mac'}`}>
      Download
    </a>;
  }
  return <button type="button" disabled className={className}
    aria-label={`Download — ${customerDownloadCaption(state)}`} title={customerDownloadCaption(state) ?? undefined}
    style={{ background: '#e5e5e5', borderColor: '#b8b8b8', color: '#737373', cursor: 'not-allowed', transform: 'none' }}>
    Download
  </button>;
}
