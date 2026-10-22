import { useEffect } from 'react';
import { CustomerLocalSetupPage } from './CustomerLocalSetupPage';

/** Local VM setup mounts without a backend account or host chat/control runtime. */
export function CustomerSetupEntry({embedded=false,accountsOnly=false}:{embedded?:boolean;accountsOnly?:boolean}={}) {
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

  return <div className={embedded ? "mx-auto min-h-screen max-w-xl bg-white px-6 py-12" : "min-h-screen bg-white"}><CustomerLocalSetupPage embedded={embedded} accountsOnly={accountsOnly} /></div>;
}
