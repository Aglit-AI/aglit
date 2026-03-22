import { useEffect } from 'react';

import type { LoginPageViewState } from '../../stores/mobile-login-page-store';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';

type UseLoginPageStateProps = LoginPageViewState;

export function useLoginPageState(props: UseLoginPageStateProps): void {
  const setPageState = useMobileLoginPageStore(state => state.setPageState);

  useEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
