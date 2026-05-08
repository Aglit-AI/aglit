import { useLayoutEffect } from 'react';

import { useMobileChatPageStore } from '../../stores/mobile-chat-page-store';

export function useNewChatPageState(props) {
  const setPageState = useMobileChatPageStore(state => state.setPageState);
  useLayoutEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
