import { customerDownloadCaption, type CustomerDownloadState } from '../hooks/useCustomerDownload';

type CustomerDownloadButtonProps = {
  state: CustomerDownloadState;
  className?: string;
};

/** Every enabled control opens the published native app store listing. */
export function CustomerDownloadButton({ state, className }: CustomerDownloadButtonProps) {
  if (state.kind === 'store') {
    return <a href={state.url} className={className}
      aria-label={state.platform === 'ios' ? 'Download on the App Store' : 'Get it on Google Play'}>
      Download
    </a>;
  }
  if (state.kind === 'ready') {
    return <a href={state.url} className={className}
      aria-label={`Get on the ${state.platform === 'windows' ? 'Microsoft Store' : 'Mac App Store'}`}>
      {state.platform === 'windows' ? 'Get on Microsoft Store' : 'Get on Mac App Store'}
    </a>;
  }
  return <button type="button" disabled className={className}
    aria-label={`Download — ${customerDownloadCaption(state)}`} title={customerDownloadCaption(state) ?? undefined}
    style={{ background: '#e5e5e5', borderColor: '#b8b8b8', color: '#737373', cursor: 'not-allowed', transform: 'none' }}>
    Download
  </button>;
}
