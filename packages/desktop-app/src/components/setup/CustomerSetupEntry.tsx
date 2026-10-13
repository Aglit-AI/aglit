import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { SettingsLoginDialog } from '../settings/SettingsLoginDialog';
import { LocalEmployeeSetupPage } from './LocalEmployeeSetupPage';

/** Setup has the shared owner login, without the host chat/control runtime. */
export function CustomerSetupEntry() {
  const auth = useAuth();
  const [showSignIn, setShowSignIn] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.isAuthResolved) return;
    // This entry does not mount App, which normally owns the desktop splash.
    // Sign-in is a ready setup surface; it must not wait for guest capabilities.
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
  }, [auth.isAuthResolved]);

  async function signIn(action: () => Promise<void>) {
    if (auth.isSigningIn) return;
    setError(null);
    try {
      await action();
    } catch {
      setShowSignIn(false);
      setError('Sign-in could not be started. Please try again.');
    }
  }

  if (!auth.isAuthResolved) {
    return <main className="flex min-h-screen items-center justify-center bg-white p-6" role="status">Checking your sign-in…</main>;
  }
  if (auth.isAuthenticated && auth.user?.email) {
    return <LocalEmployeeSetupPage key={auth.user.id} ownerEmail={auth.user.email} />;
  }
  return (
    <main className="min-h-screen bg-white px-6 py-16 text-neutral-900">
      <div className="mx-auto max-w-xl space-y-4">
        <h1 className="text-3xl font-semibold">Set up Aglit in a VM</h1>
        <p>Sign in to your Aglit account to configure your virtual employee and access your devices. Your physical computer stays outside the employee runtime.</p>
        <button type="button" disabled={auth.isSigningIn}
          onClick={() => { setError(null); setShowSignIn(true); }}
          className="rounded-lg bg-neutral-950 px-5 py-3 text-white disabled:opacity-50">Sign in to continue</button>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
      <SettingsLoginDialog isOpen={showSignIn} onClose={() => setShowSignIn(false)}
        isSigningIn={auth.isSigningIn}
        onGoogleSignIn={() => signIn(auth.signIn)}
        onAppleSignIn={() => signIn(auth.signInWithApple)}
        onXSignIn={() => signIn(auth.signInWithX)}
        onFacebookSignIn={() => signIn(auth.signInWithFacebook)}
        onMicrosoftSignIn={() => signIn(auth.signInWithMicrosoft)} />
    </main>
  );
}
