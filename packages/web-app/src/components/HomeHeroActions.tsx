import { useEffect, useId, useRef, useState } from 'react';
import { BookOpen, Box, Check, ChevronDown, Copy, Terminal } from 'lucide-react';
import { DesktopPlatformIcon } from '../../../runtime-ui/src/components/chat/shared/DesktopPlatformIcon';
import androidPlatformIcon from '../assets/android-platform.svg?inline';
import { CustomerDownloadButton } from './CustomerDownloadButton';
import { CUSTOMER_STORE_LINKS, DESKTOP_SETUP_URL, useCustomerDownload } from '../hooks/useCustomerDownload';
import { downloadMarketing } from '../content/marketingSeo';
import { CLI_INSTALL_COMMAND, CLI_INSTALL_HAS_PLATFORMS, CLI_INSTALL_PLATFORM, installerCommand } from '../publicWebEnvironment';

export function HomeHeroInstallCommand({ command: fixedCommand, analyticsLabel }: {
  command?: string;
  analyticsLabel?: string;
}) {
  // A phone visitor installs on a computer we cannot detect, and the page used
  // to show them only the Mac command. Let anyone switch to the other system.
  const [platform, setPlatform] = useState(CLI_INSTALL_PLATFORM);
  const canSwitch = fixedCommand === undefined && CLI_INSTALL_HAS_PLATFORMS;
  const command = fixedCommand ?? (canSwitch ? installerCommand(platform) : CLI_INSTALL_COMMAND);
  const other = platform === 'mac' ? 'windows' : 'mac';
  const name = (os: 'mac' | 'windows') => os === 'mac' ? 'Mac' : 'Windows';
  const [copyStatus, setCopyStatus] = useState('Copy install command');
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Could not copy. Select the command to copy it.');
    }
  };
  return (
    <div className="home-hero-command">
      {canSwitch ? (
        <button type="button" className="home-hero-command-os" data-analytics-label={`install_os_${other}`}
          aria-label={`Showing the ${name(platform)} install command. Switch to ${name(other)}.`}
          title={`Switch to ${name(other)}`}
          onClick={() => { setPlatform(other); setCopyStatus('Copy install command'); }}>
          <DesktopPlatformIcon platform={platform === 'mac' ? 'apple' : 'windows'} width={16} height={16} />
          {name(platform)}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      ) : <Terminal size={21} aria-hidden="true" />}
      <div className="home-hero-command-scroll" tabIndex={0} role="region" aria-label="Install command, scroll horizontally to read">
        <code>{command}</code>
      </div>
      <button type="button" data-analytics-label={analyticsLabel} onClick={() => { void copyCommand(); }} aria-label={copyStatus} title={copyStatus}>
        {copyStatus === 'Copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status">{copyStatus === 'Copy install command' ? '' : copyStatus}</span>
    </div>
  );
}

export function DownloadPlatformLinks() {
  return (
    <>
      <a href={CUSTOMER_STORE_LINKS.mac || DESKTOP_SETUP_URL}><DesktopPlatformIcon platform="apple" width={16} height={16} />macOS</a>
      <a href={CUSTOMER_STORE_LINKS.windows || DESKTOP_SETUP_URL}><DesktopPlatformIcon platform="windows" width={16} height={16} />Windows</a>
      <a href={CUSTOMER_STORE_LINKS.android}><img src={androidPlatformIcon} alt="" width={16} height={16} />Android</a>
      <a href={CUSTOMER_STORE_LINKS.ios}><DesktopPlatformIcon platform="apple" width={16} height={16} />iOS</a>
    </>
  );
}

const LAUNCH_FILM_ID = 'xOWqwPNnVz4';

export function HomeHeroNavigation({ consoleHref, consolePending, onConsoleIntent, onConsoleClick }: {
  consoleHref: string;
  consolePending?: boolean;
  onConsoleIntent?: () => void;
  onConsoleClick?: () => void;
}) {
  return (
    <>
    <div className="home-hero-navigation">
      <a href="/docs/" className="home-hero-action-button">
        <BookOpen size={16} aria-hidden="true" />
        Docs
      </a>
      <a
        href={consolePending ? undefined : consoleHref}
        role="link"
        tabIndex={0}
        aria-busy={consolePending || undefined}
        aria-disabled={consolePending || undefined}
        className="home-hero-action-button home-hero-console-button"
        data-analytics-skip="true"
        onPointerEnter={onConsoleIntent}
        onPointerDown={onConsoleIntent}
        onFocus={onConsoleIntent}
        onClick={event => {
          if (!onConsoleClick || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onConsoleClick();
        }}
      >
        <Terminal size={16} aria-hidden="true" />
        {consolePending ? 'Opening Console…' : 'Console'}
      </a>
    </div>
    <div className="home-hero-film">
      <iframe
        src={`https://www.youtube-nocookie.com/embed/${LAUNCH_FILM_ID}?rel=0`}
        title="Aglit: One control plane for every device"
        loading="lazy"
        allow="encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
      />
    </div>
    </>
  );
}

export function HomeSandboxDownload() {
  const download = useCustomerDownload();
  const [platformsOpen, setPlatformsOpen] = useState(false);
  const linksId = useId();
  const downloadGroup = useRef<HTMLDivElement>(null);
  const platformToggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!platformsOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!downloadGroup.current?.contains(event.target as Node)) setPlatformsOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [platformsOpen]);

  return (
    <div
      className="home-hero-download"
      ref={downloadGroup}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPlatformsOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !platformsOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setPlatformsOpen(false);
        platformToggle.current?.focus();
      }}
    >
      <CustomerDownloadButton
        state={download}
        fallbackHref={downloadMarketing.path}
        className="home-hero-action-button home-hero-download-button"
        label={download.kind === 'guide' ? (download.platform === 'mac' ? 'Set up on Mac' : 'Set up on Windows') : download.kind === 'store' ? 'Download Aglit' : 'Download Sandbox'}
        leadingIcon={<Box size={16} aria-hidden="true" />}
      />
      <button
        type="button"
        ref={platformToggle}
        className="home-hero-action-button home-hero-platform-toggle"
        aria-label="Choose a download platform"
        aria-expanded={platformsOpen}
        aria-controls={linksId}
        onClick={() => setPlatformsOpen((open) => !open)}
      >
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      <nav id={linksId} className="home-hero-store-links" aria-label="Download for your platform" hidden={!platformsOpen}
        onClick={() => setPlatformsOpen(false)}>
        <DownloadPlatformLinks />
      </nav>
    </div>
  );
}

export function HomeNextSection({ id, label, className = '' }: { id: string; label: string; className?: string }) {
  return (
    <a href={`#${id}`} className={`home-next-section ${className}`} aria-label={`Next section: ${label}`}>
      <ChevronDown size={18} aria-hidden="true" />
    </a>
  );
}
