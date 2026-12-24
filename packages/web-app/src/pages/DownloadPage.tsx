import { useState } from 'react';
import { Link } from 'react-router-dom';
import { HomeHeroInstallCommand, HomeHeroNavigation, SetupDownloadLink } from '../components/HomeHeroActions';
import { APP_CHAT_BASE_URL, APP_ORIGIN } from '../config';
import { cliSetup } from '../content/marketingSeo';
import { CUSTOMER_STORE_LINKS } from '../hooks/useCustomerDownload';
import { installerCommand } from '../publicWebEnvironment';

export function SetupInstructions() {
  const [platform, setPlatform] = useState<'mac' | 'windows'>(() =>
    typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'windows' : 'mac'
  );

  return (
    <section id="try-aglit" tabIndex={-1} aria-labelledby="try-aglit-title" className="mx-auto w-full max-w-2xl py-10 text-left">
      <h2 id="try-aglit-title" className="text-2xl font-semibold tracking-tight">Set up your computer</h2>
      <div data-analytics-section="desktop_setup">
        <p className="mt-3 leading-6">
          Use the computer you want to control. Aglit needs permission to see your screen and use your keyboard and mouse.
        </p>
        <div role="group" aria-label="Operating system" className="mt-4 flex gap-5 border-b border-current/15">
          {(['mac', 'windows'] as const).map(os => (
            <button key={os} type="button" aria-pressed={os === platform} onClick={() => setPlatform(os)}
              className="min-h-11 border-b-2 border-transparent text-sm font-semibold opacity-65 hover:opacity-100 aria-pressed:border-current aria-pressed:opacity-100">
              {os === 'mac' ? 'Mac' : 'Windows'}
            </button>
          ))}
        </div>
        <div className="mt-4 grid min-w-0 grid-cols-1 gap-3 [&_code]:w-auto [&_code]:whitespace-pre-wrap [&_code]:[overflow-wrap:anywhere]" aria-live="polite">
          <p>{platform === 'mac' ? cliSetup.mac : cliSetup.windows}</p>
          <HomeHeroInstallCommand key={platform} command={installerCommand(platform)} analyticsLabel={`copy_${platform}_installer`} />
          <SetupDownloadLink platform={platform} surface="download_page" />
        </div>
        <p className="mt-4 leading-6">
          Choose <strong>Sign in to Aglit</strong> and enable <strong>Remote Control</strong>.
          Keep the computer online, then open <strong>Console</strong> with the same account.
        </p>
      </div>
      <p id="phone" data-analytics-section="mobile_setup" className="mt-4 leading-6">
        On your phone, get Aglit for{' '}
        <a href={CUSTOMER_STORE_LINKS.ios} data-analytics-event="cta_download_click" data-analytics-label="ios" className="font-semibold underline underline-offset-4">iOS</a>
        {' '}or{' '}
        <a href={CUSTOMER_STORE_LINKS.android} data-analytics-event="cta_download_click" data-analytics-label="android" className="font-semibold underline underline-offset-4">Android</a>.
        {' '}Sign in, open a chat and tap <strong>Open desktop</strong>.
      </p>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer py-3 font-semibold">Already see “Ready for local use”?</summary>
        <p>Run <code>aglit init</code>, choose <strong>This computer</strong>, sign in and enable Remote Control. No reinstall needed.</p>
        <Link to={cliSetup.href} className="inline-block py-3 underline">Full setup guide</Link>
      </details>
    </section>
  );
}

export function DownloadPage() {
  return (
    <main className="home-page min-h-screen px-5 py-8 sm:py-14">
      <div className="mx-auto max-w-2xl">
        <header className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-2xl font-semibold tracking-tight"><Link to="/">Aglit AI</Link></h1>
          <HomeHeroNavigation consoleHref={APP_CHAT_BASE_URL || APP_ORIGIN} />
        </header>
        <section className="mt-8 rounded-xl border border-current/15 p-5 text-left" aria-labelledby="setup-requirements">
          <h2 id="setup-requirements" className="text-lg font-semibold">Before you install</h2>
          <p className="mt-2 leading-6">
            Remote Control supports Apple silicon Macs running macOS 14 or later and x64 PCs running Windows 10 or later.
            Intel Mac and Linux (x64 and ARM64) builds are in development and unavailable for download.
          </p>
          <p className="mt-2 leading-6">
            On Windows, open PowerShell as your regular user. Administrator windows cannot run setup.
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer py-3 font-semibold">Setup stopped or sign-in timed out?</summary>
            <p className="leading-6">
              If the command installed, use the resume command shown in your terminal.
              Otherwise, check your connection and disk space, then run the installer again.
              If verification failed, stop and share only the bracketed error code with support.
            </p>
          </details>
        </section>
        <SetupInstructions />
      </div>
    </main>
  );
}
