import type { MobileAccountAuthProvider } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { useMobileLoginPageStore } from '../stores/mobile-login-page-store';

let signInPending = false;

/** Only the authenticated native document bridge may request this bounded action. */
export async function signInToMobileAccount(input: unknown): Promise<void> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 1 || !Object.prototype.hasOwnProperty.call(input, 'provider')) {
    throw new Error('Invalid account sign-in request');
  }
  const provider = (input as { provider?: unknown }).provider;
  if (provider !== 'google' && provider !== 'apple' && provider !== 'facebook' && provider !== 'x') {
    throw new Error('Unsupported account sign-in provider');
  }
  if (signInPending) throw new Error('Account sign-in is already in progress');
  const state = useMobileLoginPageStore.getState().pageState;
  if (!state || state.isSigningIn) throw new Error('Account sign-in is unavailable or already in progress');
  if (provider === 'apple' && !state.isAppleAuthAvailable) throw new Error('Apple sign-in is unavailable');
  const actions: Record<MobileAccountAuthProvider, () => void> = {
    google: state.onSignIn, apple: state.onAppleSignIn,
    facebook: state.onFacebookSignIn, x: state.onXSignIn,
  };
  signInPending = true;
  try {
    await actions[provider]();
    const error = useMobileLoginPageStore.getState().pageState?.authError;
    if (error) throw new Error(error);
  } finally { signInPending = false; }
}
