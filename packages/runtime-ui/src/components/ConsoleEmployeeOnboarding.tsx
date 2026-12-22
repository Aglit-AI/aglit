import { useEffect, useRef, useState } from 'react';
import { HOME_ORIGIN } from '../../../web-app/src/config';
import installerCommands from '../../../web-app/src/installerCommands.json';
import analyticsService from '../analytics';
import { useTeamInvitations } from '../edition';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { reportActionFailure } from '../utils/failureLog';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';

const actionClassName = 'inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const quietLinkClassName = 'underline underline-offset-4 hover:opacity-80';

type SetupPlatform = 'mac' | 'windows';
// Staging accounts install the Staging build; every other host shows the public command.
const stagingRelease = /(^|\.)staging\./.test(new URL(HOME_ORIGIN).hostname);
const installerCommand = (platform: SetupPlatform) => installerCommands[platform][stagingRelease ? 'staging' : 'production'];
const setupDownloadUrl = (platform: SetupPlatform) =>
  `${HOME_ORIGIN}/downloads/Aglit-Setup${stagingRelease ? '-Staging' : ''}.${platform === 'mac' ? 'dmg' : 'exe'}`;
const setupGuideUrl = `${HOME_ORIGIN}/download/`;
// A computer signs in and registers within a few seconds of finishing setup.
const COMPUTER_CHECK_INTERVAL_MS = 15_000;

const isPhoneBrowser = () => {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && navigator.platform === 'MacIntel');
};

const track = (name: string, data?: Record<string, string>) => {
  try { analyticsService.trackEvent(name, data); } catch { /* Counting must never block setup. */ }
};

/** Setup steps for an account's first computer, shown on the computer itself. */
function ComputerSetup({ account }: { account: string | null }) {
  const [platform, setPlatform] = useState<SetupPlatform>(() =>
    typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'windows' : 'mac');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const command = installerCommand(platform);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyStatus('copied');
      track('console_setup_command_copied', { setup_platform: platform });
    } catch (failure) {
      reportActionFailure({ what: 'copy-setup-command', reason: failure instanceof Error ? failure.message : String(failure) });
      setCopyStatus('failed');
      track('console_setup_command_copy_failed', { setup_platform: platform });
    }
  };
  return (
    <div className="flex w-full flex-col gap-4 text-left">
      <div role="group" aria-label="Operating system" className="flex gap-5 border-b border-[var(--aglit-color-border)]">
        {(['mac', 'windows'] as const).map(os => (
          <button key={os} type="button" aria-pressed={os === platform}
            onClick={() => { setPlatform(os); setCopyStatus('idle'); }}
            className="min-h-11 border-b-2 border-transparent text-sm font-semibold opacity-65 hover:opacity-100 aria-pressed:border-current aria-pressed:opacity-100">
            {os === 'mac' ? 'Mac' : 'Windows'}
          </button>
        ))}
      </div>
      <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm leading-6">
        <li>
          {platform === 'mac'
            ? 'Open Terminal on the Mac you want your AI to use and paste this command.'
            : 'Open PowerShell as your regular user (not Administrator) on the PC you want your AI to use and paste this command.'}
          <div className="mt-2 flex items-stretch gap-2">
            <code tabIndex={0} role="region" aria-label="Install command"
              className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-3 py-2 font-mono text-[13px] leading-6">
              {command}
            </code>
            <button type="button" className={actionClassName} onClick={() => { void copy(); }}>
              {copyStatus === 'copied' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="mt-2 text-[13px] opacity-75" role="status">
            {copyStatus === 'failed' ? 'Could not copy. Select the command to copy it. ' : ''}
            Prefer not to use a terminal?{' '}
            <a href={setupDownloadUrl(platform)} download className={quietLinkClassName}
              onClick={() => track('console_setup_download_clicked', { setup_platform: platform })}>
              Download Aglit Setup for {platform === 'mac' ? 'Mac' : 'Windows'}
            </a>
          </p>
        </li>
        <li>
          Choose <strong>Sign in to Aglit</strong>{account ? <> and sign in as <span className="break-all">{account}</span></> : null}.
        </li>
        <li>
          Answer <strong>Yes</strong> to Anywhere Access, then allow the screen permissions it asks for.
        </li>
      </ol>
      <p className="text-[13px] opacity-75">
        Needs an Apple silicon Mac with macOS 12 or later, or an x64 PC with Windows 10 or later.{' '}
        <a href={setupGuideUrl} className={quietLinkClassName}>Setup guide</a>
      </p>
    </div>
  );
}

/** A phone cannot run the installer, so hand the link to the computer that can. */
function SendToComputer() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const send = async () => {
    const shareData = { title: 'Set up Aglit', text: 'Open this on your Mac or PC to set up Aglit.', url: setupGuideUrl };
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share(shareData);
        track('console_setup_link_shared', { share_method: 'share_sheet' });
        return;
      }
      await navigator.clipboard.writeText(setupGuideUrl);
      setStatus('copied');
      track('console_setup_link_shared', { share_method: 'copy' });
    } catch (error) {
      // Closing the share sheet is a choice, not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      reportActionFailure({ what: 'share-setup-link', reason: error instanceof Error ? error.message : String(error) });
      setStatus('failed');
    }
  };
  return (
    <div className="flex w-full flex-col items-center gap-3 text-sm leading-6">
      <p>Aglit runs your AI on a Mac or Windows PC. Open this link on that computer to set it up:</p>
      <p className="break-all font-mono text-[13px]">{setupGuideUrl.replace(/^https:\/\//, '')}</p>
      <button type="button" className={actionClassName} onClick={() => { void send(); }}>
        {status === 'copied' ? 'Link copied' : 'Send the link to my computer'}
      </button>
      {status === 'failed' ? <p role="alert">Could not share the link. Type it on your computer instead.</p> : null}
    </div>
  );
}

/** Everything a new account needs to connect a first computer. Presentation only. */
export function ConsoleFirstComputerSetup({ account, onPhone, autoCheck, checking, onCheck }: {
  account: string | null;
  onPhone: boolean;
  autoCheck: boolean;
  checking: boolean;
  onCheck: () => void;
}) {
  return (
    <section aria-labelledby="console-setup-title" className="flex w-full max-w-xl flex-col items-center gap-4">
      <h1 id="console-setup-title" className="text-xl font-semibold">Connect your first computer</h1>
      {onPhone ? <SendToComputer /> : (
        <>
          <p className="text-sm leading-6">
            Your AI employees work on your own computer. Set it up once and it opens here, and on your phone.
          </p>
          <ComputerSetup account={account} />
        </>
      )}
      <div className="flex flex-col items-center gap-2 text-sm">
        <p role="status" className="opacity-75">
          {autoCheck ? 'Waiting for your computer. This page opens it when setup finishes.' : 'Finished setup on your computer?'}
        </p>
        <button type="button" className={actionClassName} disabled={checking} onClick={onCheck}>
          {checking ? 'Checking…' : 'Check now'}
        </button>
      </div>
    </section>
  );
}

export function ConsoleEmployeeOnboarding({ onEmployeesChanged, checkForComputer }: {
  onEmployeesChanged: () => Promise<void>;
  /** Resolves true once the account has a computer. Absent on hosts that cannot check quietly. */
  checkForComputer?: () => Promise<boolean>;
}) {
  const invitationState = useTeamInvitations(() => { void onEmployeesChanged(); });
  const [notificationsDismissed, setNotificationsDismissed] = useState(false);
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const signOut = useRemoteBootstrapStore(state => state.onRemoteAccountLogout);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const hasInvitations = invitationState.invitations.length > 0;
  // Invitations are optional: a failed invitation check must not hide the setup steps.
  const showSetup = !hasInvitations && (invitationState.resolved || Boolean(invitationState.error));
  const [onPhone] = useState(isPhoneBrowser);

  const reportedShown = useRef(false);
  useEffect(() => {
    if (!showSetup || reportedShown.current) return;
    reportedShown.current = true;
    track('console_setup_shown', { setup_surface: onPhone ? 'phone' : 'computer' });
  }, [showSetup, onPhone]);

  // Open the new computer without a reload once setup finishes in the terminal.
  const employeesChanged = useRef(onEmployeesChanged);
  employeesChanged.current = onEmployeesChanged;
  useEffect(() => {
    if (!showSetup || !checkForComputer) return;
    let stopped = false;
    let running = false;
    const check = async () => {
      if (stopped || running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        if (await checkForComputer() && !stopped) {
          stopped = true;
          track('console_setup_computer_connected', { setup_surface: onPhone ? 'phone' : 'computer' });
          await employeesChanged.current();
        }
      } catch {
        // Offline or signed out: the next check, or the button below, tries again.
      } finally { running = false; }
    };
    const timer = window.setInterval(() => { void check(); }, COMPUTER_CHECK_INTERVAL_MS);
    const onVisible = () => { void check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [showSetup, checkForComputer, onPhone]);

  return (
    // The empty before/after boxes center short content and still let tall content scroll from its top.
    <main className="safe-area-container flex h-[100dvh] flex-col items-center gap-5 overflow-y-auto bg-[var(--aglit-color-canvas)] p-4 text-center text-[var(--aglit-color-text)] before:flex-1 before:content-[''] after:flex-1 after:content-['']">
      {hasInvitations ? (
        <button type="button" className={actionClassName} onClick={() => setNotificationsDismissed(false)}>
          Open Notifications
        </button>
      ) : showSetup ? (
        <>
        <ConsoleFirstComputerSetup account={account} onPhone={onPhone} autoCheck={Boolean(checkForComputer)} checking={checking}
          onCheck={async () => {
            setChecking(true);
            track('console_setup_check_clicked');
            try { await onEmployeesChanged(); } finally { setChecking(false); }
          }} />
        {invitationState.error ? (
          <p role="status" className="text-[13px] opacity-75">
            {invitationState.error}{' '}
            <button type="button" className={quietLinkClassName} disabled={invitationState.loading}
              onClick={() => void invitationState.refresh()}>
              {invitationState.loading ? 'Checking…' : 'Try again'}
            </button>
          </p>
        ) : null}
        </>
      ) : <p role="status">Checking for team invitations…</p>}

      {account && signOut ? (
        <div className="flex flex-col items-center gap-2 text-sm">
          <span className="break-all">Signed in as {account}</span>
          <button type="button" className={actionClassName} disabled={signingOut} onClick={async () => {
            setSigningOut(true);
            setSignOutFailed(false);
            try { await signOut(); }
            catch (failure) {
              reportActionFailure({ what: 'sign-out', reason: failure instanceof Error ? failure.message : String(failure) });
              setSignOutFailed(true);
            }
            finally { setSigningOut(false); }
          }}>
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
          {signOutFailed ? <p role="alert">Could not sign out. Please try again.</p> : null}
        </div>
      ) : null}

      {hasInvitations ? (
        <ApprovalOversightDialog
          isOpen={!notificationsDismissed}
          onClose={() => setNotificationsDismissed(true)}
          items={[]}
          teamInvitations={invitationState}
          onDecision={async () => { throw new Error('No employee approval request is available.'); }}
          onResolved={() => undefined}
        />
      ) : null}
    </main>
  );
}
