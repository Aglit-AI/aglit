import { useEffect } from 'react';

import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';

export function useLoginPageState(props) {
  const setPageState = useMobileLoginPageStore(state => state.setPageState);
  useEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
