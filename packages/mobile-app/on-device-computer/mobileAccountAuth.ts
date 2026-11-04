import { useMobileLoginPageStore } from '../stores/mobile-login-page-store';

let pending = false;

/** Preserve the selected provider; this action must never open another picker. */
export async function signInToMobileAccount(input: unknown): Promise<void> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).join(',') !== 'provider') throw new Error('Invalid account sign-in request');
  const provider = (input as { provider?: unknown }).provider;
  if (provider !== 'google' && provider !== 'apple' && provider !== 'facebook' && provider !== 'x') {
    throw new Error('Unsupported account sign-in provider');
  }
  if (pending) throw new Error('Account sign-in is already in progress');
  const state = useMobileLoginPageStore.getState().pageState;
  if (!state || state.isSigningIn) throw new Error('Account sign-in is unavailable or already in progress');
  if (provider === 'apple' && !state.isAppleAuthAvailable) throw new Error('Apple sign-in is unavailable');
  const action = provider === 'google' ? state.onSignIn : provider === 'apple'
    ? state.onAppleSignIn : provider === 'facebook' ? state.onFacebookSignIn : state.onXSignIn;
  pending = true;
  try { await action(); } finally { pending = false; }
}
