import type { ReactNode } from 'react';
import { customerDownloadCaption, type CustomerDownloadState } from '../hooks/useCustomerDownload';

type CustomerDownloadButtonProps = {
  state: CustomerDownloadState;
  className?: string;
  label?: string;
  leadingIcon?: ReactNode;
  fallbackHref?: string;
};

export function CustomerDownloadButton({ state, className, label, leadingIcon, fallbackHref }: CustomerDownloadButtonProps) {
  const content = <>{leadingIcon}{label ?? 'Download'}</>;
  if (state.kind === 'guide') {
    return <a href={state.url} className={className}>{content}</a>;
  }
  if (state.kind === 'store') {
    return <a href={state.url} className={className}
      aria-label={label
        ? `${label} on ${state.platform === 'ios' ? 'the App Store' : 'Google Play'}`
        : state.platform === 'ios' ? 'Download on the App Store' : 'Get it on Google Play'}>
      {content}
    </a>;
  }
  if (state.kind === 'ready') {
    return <a href={state.url} className={className}
      aria-label={`${label ?? 'Get'} on the ${state.platform === 'windows' ? 'Microsoft Store' : 'Mac App Store'}`}>
      {content}
    </a>;
  }
  if (fallbackHref) return <a href={fallbackHref} className={className}>{content}</a>;
  return <button type="button" disabled className={className}
    aria-label={`${label ?? 'Download'} — ${customerDownloadCaption(state)}`} title={customerDownloadCaption(state) ?? undefined}
    style={{ background: '#e5e5e5', borderColor: '#b8b8b8', color: '#737373', cursor: 'not-allowed', transform: 'none' }}>
    {content}
  </button>;
}
