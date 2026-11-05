import { useEffect, useState } from 'react';
import { getMobileComputersBridge } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { isMobileNativeRuntimeView, mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import { useAuth } from '../../hooks/useAuth';
import { SettingsLoginDialog } from './SettingsLoginDialog';

/** Aglit account login discovers existing model hosts; it does not start provider OAuth. */
export function ExistingModelsLoginLink() {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { if (auth.user) setOpen(false); }, [auth.user]);
  const native = mobileNativeRuntimeBridge();
  const computers = getMobileComputersBridge();
  const mobile = isMobileNativeRuntimeView() || Boolean(computers);
  const href = mobile ? 'aglit-mobile://close-chat?action=sign-in' : '#account-login';
  return <>
    <a href={href} className="underline underline-offset-2" onClick={event => {
      setError(false);
      if (mobile) {
        const signIn = native?.signIn?.bind(native) ?? computers?.signIn?.bind(computers);
        if (!signIn) return; // Older mobile shells handle the existing native deep link.
        event.preventDefault();
        void signIn().catch(() => setError(true));
      } else { event.preventDefault(); setOpen(true); }
    }}>Login to use your existing models</a>
    {error && <span role="alert" className="block text-xs text-red-600">Couldn’t open login. Try again.</span>}
    {!mobile && <SettingsLoginDialog isOpen={open} onClose={() => setOpen(false)} zIndex={100016}
      isSigningIn={auth.isSigningIn} onGoogleSignIn={auth.signIn} onAppleSignIn={auth.signInWithApple}
      onXSignIn={auth.signInWithX} onFacebookSignIn={auth.signInWithFacebook} onMicrosoftSignIn={auth.signInWithMicrosoft} />}
  </>;
}
