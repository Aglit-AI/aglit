import { useState } from 'react';
import { CustomerDownloadButton } from './CustomerDownloadButton';
import { CUSTOMER_STORE_LINKS, useCustomerDownload } from '../hooks/useCustomerDownload';

import { CLI_INSTALL_COMMAND as INSTALL_COMMAND } from '../publicWebEnvironment';

export function HomeHeroActions({ onConsoleClick }: { onConsoleClick: () => void }) {
  const download = useCustomerDownload();
  const [copyStatus, setCopyStatus] = useState('Copy install command');
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMAND);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Could not copy. Select the command to copy it.');
    }
  };
  return <div className="home-hero-actions">
    <div className="home-hero-action-row">
      <span>Let AI control this computer</span>
      <div className="home-hero-command">
        <div className="home-hero-command-scroll" tabIndex={0} role="region" aria-label="Install command, scroll horizontally to read">
          <code><span className="home-hero-command-prompt" aria-hidden="true">$ </span>{INSTALL_COMMAND}</code>
        </div>
        <button type="button" onClick={() => { void copyCommand(); }} aria-label={copyStatus} title={copyStatus}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="8" y="8" width="12" height="14" rx="2"/><path d="M16 8V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/></svg>
        </button>
        <span className="sr-only" role="status">{copyStatus === 'Copy install command' ? '' : copyStatus}</span>
      </div>
    </div>
    <div className="home-hero-action-row">
      <span>Give your AI its own computer</span>
      <div className="home-hero-download">
        <CustomerDownloadButton state={download} className="home-hero-action-button home-hero-download-button" />
        <nav className="home-hero-store-links" aria-label="Download for your platform">
          <a href={CUSTOMER_STORE_LINKS.mac}>macOS</a><span aria-hidden="true">·</span>
          <a href={CUSTOMER_STORE_LINKS.windows}>Windows</a><span aria-hidden="true">·</span>
          <a href={CUSTOMER_STORE_LINKS.ios}>iOS</a><span aria-hidden="true">·</span>
          <a href={CUSTOMER_STORE_LINKS.android}>Android</a>
        </nav>
      </div>
    </div>
    <div className="home-hero-action-row">
      <span>View &amp; control your computers</span>
      <button type="button" className="home-hero-action-button" onClick={onConsoleClick} data-analytics-skip="true">Console</button>
    </div>
  </div>;
}
