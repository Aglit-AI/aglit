import { useEffect } from 'react';

declare global {
  interface Window {
    __AGLIT_SHOW_STARTUP_SPLASH__?: boolean;
    __AGLIT_HIDE_STARTUP_SPLASH__?: () => void;
  }
}

export const useStartupSplash = (isReady: boolean) => {
  useEffect(() => {
    if (!isReady) {
      return;
    }
    if (!window.__AGLIT_SHOW_STARTUP_SPLASH__) {
      return;
    }
    window.__AGLIT_HIDE_STARTUP_SPLASH__?.();
  }, [isReady]);
};
