import { useEffect, useState } from 'react';
import { getMobileComputersBridge } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { mobileNativeAccountSignIn, mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import { useAuth } from '../../hooks/useAuth';
import { SettingsLoginDialog } from './SettingsLoginDialog';

/** Aglit account login discovers existing model hosts; it does not start provider OAuth. */
function DesktopExistingModelsLoginLink() {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (auth.user) setOpen(false); }, [auth.user]);
  return <>
    <a href="#account-login" className="underline underline-offset-2" onClick={event => {
      event.preventDefault(); setOpen(true);
    }}>or log in to Aglit to view your existing models and employees</a>
    <SettingsLoginDialog isOpen={open} onClose={() => setOpen(false)} zIndex={100016}
      isSigningIn={auth.isSigningIn} onGoogleSignIn={auth.signIn} onAppleSignIn={auth.signInWithApple}
      onXSignIn={auth.signInWithX} onFacebookSignIn={auth.signInWithFacebook} onMicrosoftSignIn={auth.signInWithMicrosoft} />
  </>;
}

/** Use the native capability even before a local computer is ready. */
export function ExistingModelsLoginLink() {
  const auth = useAuth();
  const [error, setError] = useState(false);
  const [, setAccountAvailability] = useState(0);
  useEffect(() => {
    // The native document can receive login capability after setup first mounts.
    // Treat the event as invalidation only; the native bridge still admits login.
    const refresh = () => setAccountAvailability(value => value + 1);
    window.addEventListener('aglitNativeAccountAvailability', refresh);
    refresh();
    return () => window.removeEventListener('aglitNativeAccountAvailability', refresh);
  }, []);
  if (!auth.isAuthResolved || auth.isAuthenticated || auth.isSigningIn) return null;
  const native = mobileNativeRuntimeBridge();
  const computers = getMobileComputersBridge();
  if (!native && !computers) return <DesktopExistingModelsLoginLink />;
  const signIn = native ? mobileNativeAccountSignIn() : computers?.signIn?.bind(computers);
  if (!signIn) return null;
  return <>
    <a href="aglit-mobile://close-chat?action=sign-in" className="underline underline-offset-2" onClick={event => {
      event.preventDefault(); setError(false);
      void Promise.resolve().then(signIn).catch(() => setError(true));
    }}>or log in to Aglit to view your existing models and employees</a>
    {error && <span role="alert" className="block text-xs text-red-600">Couldn’t open login. Try again.</span>}
  </>;
}
