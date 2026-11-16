import { useState } from 'react';
import { Box, Check, Copy, Terminal } from 'lucide-react';
import { DesktopPlatformIcon } from '../../../runtime-ui/src/components/chat/shared/DesktopPlatformIcon';
import androidPlatformIcon from '../assets/android-platform.svg?inline';
import { CustomerDownloadButton } from './CustomerDownloadButton';
import { CUSTOMER_STORE_LINKS, useCustomerDownload } from '../hooks/useCustomerDownload';

import { CLI_INSTALL_COMMAND as INSTALL_COMMAND } from '../publicWebEnvironment';

export function HomeHeroInstallCommand() {
  const [copyStatus, setCopyStatus] = useState('Copy install command');
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMAND);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Could not copy. Select the command to copy it.');
    }
  };
  return (
    <div className="home-hero-command">
      <Terminal size={21} aria-hidden="true" />
      <div className="home-hero-command-scroll" tabIndex={0} role="region" aria-label="Install command, scroll horizontally to read">
        <code>{INSTALL_COMMAND}</code>
      </div>
      <button type="button" onClick={() => { void copyCommand(); }} aria-label={copyStatus} title={copyStatus}>
        {copyStatus === 'Copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status">{copyStatus === 'Copy install command' ? '' : copyStatus}</span>
    </div>
  );
}

export function HomeHeroNavigation({ onConsoleClick }: { onConsoleClick: () => void }) {
  const download = useCustomerDownload();
  return (
    <div className="home-hero-navigation">
      <div className="home-hero-action-row">
        <button type="button" className="home-hero-action-button" onClick={onConsoleClick} data-analytics-skip="true">
          <Terminal size={18} aria-hidden="true" />
          Console
        </button>
        <CustomerDownloadButton
          state={download}
          className="home-hero-action-button home-hero-download-button"
          label={download.kind === 'store' ? 'Download Aglit' : 'Download Sandbox'}
          leadingIcon={<Box size={18} aria-hidden="true" />}
        />
      </div>
      <nav className="home-hero-store-links" aria-label="Download for your platform">
        <a href={CUSTOMER_STORE_LINKS.mac}><DesktopPlatformIcon platform="apple" width={15} height={15} />macOS</a>
        <a href={CUSTOMER_STORE_LINKS.windows}><DesktopPlatformIcon platform="windows" width={15} height={15} />Windows</a>
        <a href={CUSTOMER_STORE_LINKS.android}><img src={androidPlatformIcon} alt="" width={15} height={15} />Android</a>
        <a href={CUSTOMER_STORE_LINKS.ios}><DesktopPlatformIcon platform="apple" width={15} height={15} />iOS</a>
      </nav>
    </div>
  );
}
