import { useEffect, useState } from 'react';
import { CustomerLocalSetupPage } from './CustomerLocalSetupPage';
import { CustomerSetupStateHeader } from './CustomerSetupStateHeader';

/** Local VM setup mounts without a backend account or host chat/control runtime. */
export function CustomerSetupEntry({embedded=false,accountsOnly=false,automaticStart=true}:{embedded?:boolean;accountsOnly?:boolean;automaticStart?:boolean}={}) {
  const [paused, setPaused] = useState(!automaticStart);
  useEffect(() => {
    // This entry does not mount App, which normally owns the desktop splash.
    // Local setup is ready without authentication or guest capabilities.
    const startup = window as unknown as {
      __AGLIT_HIDE_STARTUP_SPLASH__?: () => void;
      __AGLIT_REQUEST_STARTUP_HIDE__?: () => void;
    };
    const requestHide = startup.__AGLIT_HIDE_STARTUP_SPLASH__ ?? startup.__AGLIT_REQUEST_STARTUP_HIDE__;
    if (typeof requestHide === 'function') {
      requestHide();
      return;
    }
    const splash = document.getElementById('initial-startup-screen');
    if (!splash) return;
    splash.classList.add('startup-hidden');
    const timer = window.setTimeout(() => splash.remove(), 900);
    return () => window.clearTimeout(timer);
  }, []);

  if (paused) return <main className="aglit-host-setup-surface flex min-h-screen items-center justify-center bg-white p-6 text-center text-neutral-950"><div className="space-y-4">
    <CustomerSetupStateHeader title="Development mini computer" description="Automatic startup is paused." descriptionClassName="text-sm text-neutral-500" />
    <button type="button" className="rounded-lg bg-neutral-950 px-4 py-2 text-sm font-medium text-white" onClick={() => setPaused(false)}>Start mini computer</button>
  </div></main>;
  // The native Host remaps this surface for dark appearance; other clients keep it light.
  return <div className={`aglit-host-setup-surface ${embedded ? accountsOnly ? "flex min-h-screen items-center justify-center bg-white px-6 py-12" : "mx-auto min-h-screen max-w-xl bg-white px-6 py-12" : "min-h-screen bg-white"}`}><CustomerLocalSetupPage embedded={embedded} accountsOnly={accountsOnly} /></div>;
}
