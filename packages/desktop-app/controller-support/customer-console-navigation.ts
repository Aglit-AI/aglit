import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';

/** The ordinary sign-in page has no native guest IPC authority. */
export function isCustomerConsoleSignInNavigation(current: string, target: string): boolean {
  try {
    const isSignIn = (url: URL) => {
      if (url.origin !== 'https://aglit.ai' || url.pathname !== '/' || url.username || url.password || url.searchParams.get('login') !== '1') return false;
      const redirect = new URL(url.searchParams.get('redirectTo') ?? '');
      return redirect.origin === CUSTOMER_HOST_CONSOLE_ORIGIN && !redirect.username && !redirect.password;
    };
    const from = new URL(current);
    return (from.origin === CUSTOMER_HOST_CONSOLE_ORIGIN || isSignIn(from)) && isSignIn(new URL(target));
  } catch { return false; }
}
