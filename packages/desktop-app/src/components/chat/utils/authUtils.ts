/**
 * Utility functions for authentication handling
 */

export interface AuthHandlerOptions {
  startAuth: (provider: string, user: string) => Promise<string>;
  waitForAuth: (provider: string, user: string, maxWaitTime?: number) => Promise<boolean>;
  setIsAuthenticating: (value: boolean) => void;
}

/**
 * Handle Google OAuth re-authentication
 */
export const createGoogleReauthHandler = ({
  startAuth,
  waitForAuth,
  setIsAuthenticating,
}: AuthHandlerOptions) => {
  return async () => {
    try {
      setIsAuthenticating(true);
      await startAuth('google', 'default-user');
      await waitForAuth('google', 'default-user');
      // Reload the page or trigger a re-execution of the tool
      window.location.reload();
    } catch (error) {
      console.error('Re-authentication failed:', error);
    } finally {
      setIsAuthenticating(false);
    }
  };
};
