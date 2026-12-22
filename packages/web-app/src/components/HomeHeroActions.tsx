import { useEffect, useId, useRef, useState } from 'react';
import { BookOpen, Box, Check, ChevronDown, Copy, Terminal } from 'lucide-react';
import { DesktopPlatformIcon } from '../../../runtime-ui/src/components/chat/shared/DesktopPlatformIcon';
import androidPlatformIcon from '../assets/android-platform.svg?inline';
import { CustomerDownloadButton } from './CustomerDownloadButton';
import { CUSTOMER_STORE_LINKS, DESKTOP_SETUP_URL, useCustomerDownload } from '../hooks/useCustomerDownload';
import { downloadMarketing } from '../content/marketingSeo';
import { CLI_INSTALL_COMMAND, installerCommand, setupDownloadUrl } from '../publicWebEnvironment';
import { trackEvent } from '../utils/analytics';
import { AGLIT_SOURCE_REPO_URL } from '@aglit-ai/types';
import { showOpenSource } from '../content/openSource';
import { SocialBrandIcon } from './Footer';

export function HomeHeroInstallCommand({ command = CLI_INSTALL_COMMAND, analyticsLabel }: {
  command?: string;
  analyticsLabel?: string;
}) {
  const [copyStatus, setCopyStatus] = useState('Copy install command');
  // Classify the displayed command, including manual OS switches and custom builds.
  const platform = command === installerCommand('windows') ? 'windows'
    : command === installerCommand('mac') ? 'mac' : 'other';
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      setCopyStatus('Could not copy. Select the command to copy it.');
      trackEvent(`command_copy_failure_${platform}`);
      return;
    }
    setCopyStatus('Copied');
    trackEvent(`command_copy_success_${platform}`);
  };
  return (
    <div className="home-hero-command">
      <Terminal size={21} aria-hidden="true" />
      <div className="home-hero-command-scroll" tabIndex={0} role="region" aria-label="Install command, scroll horizontally to read">
        <code>{command}</code>
      </div>
      <button
        type="button"
        data-analytics-event={`command_copy_attempt_${platform}`}
        data-analytics-label={analyticsLabel ?? 'Copy install command'}
        onClick={() => { void copyCommand(); }}
        aria-label={copyStatus}
        title={copyStatus}
      >
        {copyStatus === 'Copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status">{copyStatus === 'Copy install command' ? '' : copyStatus}</span>
    </div>
  );
}

type SetupPlatform = 'mac' | 'windows';

/** Phones and tablets cannot use the desktop setup download. */
function isPhoneVisitor(): boolean {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && navigator.platform === 'MacIntel');
}

function detectSetupPlatform(): SetupPlatform | null {
  const agent = navigator.userAgent;
  if (isPhoneVisitor()) return null;
  return /Windows/i.test(agent) ? 'windows' : /Macintosh|Mac OS X/i.test(agent) ? 'mac' : null;
}

/**
 * Quiet alternative under the copy-command box for people who don't use a terminal:
 * a signed download that opens Terminal or PowerShell and runs that same command.
 * Renders nothing on phones, other systems and custom installs.
 */
export function SetupDownloadLink({ platform: chosen, surface }: { platform?: SetupPlatform; surface: string }) {
  const [detected, setDetected] = useState<SetupPlatform | null>(null);
  useEffect(() => { if (!chosen) setDetected(detectSetupPlatform()); }, [chosen]);
  const platform = chosen ?? detected;
  const href = platform ? setupDownloadUrl(platform) : null;
  if (!platform || !href) return null;
  return (
    <p className="home-hero-setup-download">
      or{' '}
      <a
        href={href}
        download
        data-analytics-skip="true"
        onClick={() => trackEvent(`setup_download_click_${platform}`, { surface })}
      >
        {platform === 'mac' ? 'download for Mac' : 'download for Windows'}
      </a>
    </p>
  );
}

/** Quiet link to the source, placed below the main actions. */
function GitHubSourceLink({ className }: { className: string }) {
  if (!showOpenSource) return null;
  return (
    <a
      href={AGLIT_SOURCE_REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`home-hero-source-link ${className}`}
      data-analytics-event="github_source_click"
      data-analytics-label="home_hero"
    >
      <SocialBrandIcon linkKey="github" />
      View source code on GitHub
    </a>
  );
}

/** The homepage install command, with the source link below it on wide screens. */
export function HomeHeroInstall() {
  return (
    <>
      <HomeHeroInstallCommand />
      <GitHubSourceLink className="home-hero-source-wide" />
    </>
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

export function HomeHeroNavigation({ consoleHref, consolePending, onConsoleIntent, onConsoleClick }: {
  consoleHref: string;
  consolePending?: boolean;
  onConsoleIntent?: () => void;
  onConsoleClick?: () => void;
}) {
  return (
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
          if (consolePending) return;
          if (!onConsoleClick || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            trackEvent('remote_access_click', { surface: onConsoleClick ? 'marketing_nav' : 'download_nav' });
            return;
          }
          event.preventDefault();
          onConsoleClick();
        }}
      >
        <Terminal size={16} aria-hidden="true" />
        {consolePending ? 'Opening Console…' : 'Console'}
      </a>
      {/* Narrow screens stack these buttons under the hero copy, so the link goes below them there. */}
      {onConsoleClick && <GitHubSourceLink className="home-hero-source-narrow" />}
    </div>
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
