import { useState } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { DesktopPlatformIcon } from '../../../runtime-ui/src/components/chat/shared/DesktopPlatformIcon';
import androidIcon from '../assets/android-platform.svg?inline';
import { HomeHeroInstallCommand } from '../components/HomeHeroActions';
import { CUSTOMER_STORE_LINKS } from '../hooks/useCustomerDownload';
import { installerCommand } from '../publicWebEnvironment';

const stores = [
  { id: 'ios', title: 'App Store', devices: 'iPhone & iPad' },
  { id: 'android', title: 'Google Play', devices: 'Android' },
] as const;

export function DownloadPage() {
  const [platform, setPlatform] = useState<'mac' | 'windows'>(() =>
    typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'windows' : 'mac'
  );
  const isMac = platform === 'mac';

  return (
    <main className="min-h-screen bg-[#f5f6f8] px-5 py-8 text-slate-950 sm:py-14">
      <div className="mx-auto flex max-w-2xl flex-col items-start">
        <a href="/" className="inline-flex items-center gap-2 font-semibold">
          <img src="/logo-icon.png" alt="" width="32" height="32" className="rounded-lg" />
          Aglit AI
        </a>
        <h1 className="mt-6 text-4xl font-semibold tracking-tight sm:text-5xl">Download Aglit AI</h1>
        <p className="mt-3 text-slate-700">
          Run AI agents on your computer and check their work from your phone.
        </p>
        <section className="mt-7 w-full sm:order-last sm:border-t sm:border-slate-300 sm:pt-6" data-analytics-section="mobile_setup">
          <h2 className="text-xl font-semibold">Connect your phone</h2>
          <p className="mt-2 text-slate-700">
            Enable Anywhere Access on your computer, keep it online and sign in with the same account on your phone.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {stores.map(store => (
              <a
                key={store.id}
                href={CUSTOMER_STORE_LINKS[store.id]}
                data-analytics-event="cta_download_click"
                data-analytics-label={store.id}
                className="flex items-center gap-3 rounded-xl border border-slate-300 bg-white px-4 py-3 hover:border-slate-600"
              >
                {store.id === 'ios'
                  ? <DesktopPlatformIcon platform="apple" width={24} height={24} />
                  : <img src={androidIcon} alt="" width="24" height="24" />}
                <span className="font-semibold">
                  {store.title}
                  <span className="block text-sm font-normal text-slate-600">{store.devices}</span>
                </span>
                <ArrowUpRight className="ml-auto" size={18} aria-hidden="true" />
              </a>
            ))}
          </div>
          <a href="/docs/#mobile-app-control" className="mt-4 inline-flex items-center gap-2 text-sm font-semibold hover:underline">
            Open your desktop from your phone <ArrowRight size={16} aria-hidden="true" />
          </a>
        </section>
        <section className="mt-7 w-full border-t border-slate-300 pt-6 sm:border-0 sm:pt-0" data-analytics-section="desktop_setup">
          <h2 className="text-xl font-semibold">Set up your computer</h2>
          <div role="group" aria-label="Operating system" className="mt-4 flex gap-1 rounded-xl bg-slate-200 p-1">
            {(['mac', 'windows'] as const).map(os => (
              <button
                key={os}
                type="button"
                aria-pressed={os === platform}
                onClick={() => setPlatform(os)}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition hover:bg-white/60 aria-pressed:bg-white aria-pressed:shadow-sm"
              >
                <DesktopPlatformIcon platform={os === 'mac' ? 'apple' : 'windows'} width={18} height={18} />
                {os === 'mac' ? 'Mac' : 'Windows'}
              </button>
            ))}
          </div>
          <div className="mt-4 [&_.home-hero-command]:mt-3" aria-live="polite">
            <p className="text-slate-700">
              {isMac
                ? 'Open Terminal on your Apple silicon Mac. Paste the command and press Return.'
                : 'Open PowerShell as a regular user on your Windows x64 PC. Paste the command and press Enter.'}
            </p>
            <HomeHeroInstallCommand key={platform} command={installerCommand(platform)} analyticsLabel={`copy_${platform}_installer`} />
          </div>
          <a href="/docs/#initialize-a-device" className="mt-3 inline-flex items-center gap-2 text-sm font-semibold hover:underline">
            Follow the setup guide <ArrowRight size={16} aria-hidden="true" />
          </a>
        </section>
      </div>
    </main>
  );
}
