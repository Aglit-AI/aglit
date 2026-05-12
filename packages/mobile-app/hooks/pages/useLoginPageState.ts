import { useEffect } from 'react';

import type { LoginPageViewState } from '../../stores/mobile-login-page-store';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';

type UseLoginPageStateProps = LoginPageViewState;

export function useLoginPageState(
  props: UseLoginPageStateProps,
  options?: { enabled?: boolean }
): void {
  const setPageState = useMobileLoginPageStore(state => state.setPageState);
  const enabled = options?.enabled ?? true;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    setPageState(props);
  }, [enabled, props, setPageState]);
}
