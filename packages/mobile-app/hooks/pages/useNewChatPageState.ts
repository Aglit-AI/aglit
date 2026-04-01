import { useLayoutEffect } from 'react';

import type { NewChatPageViewState } from '../../stores/mobile-chat-page-store';
import { useMobileChatPageStore } from '../../stores/mobile-chat-page-store';

type UseNewChatPageStateProps = NewChatPageViewState;

export function useNewChatPageState(props: UseNewChatPageStateProps): void {
  const setPageState = useMobileChatPageStore(state => state.setPageState);

  useLayoutEffect(() => {
    setPageState(props);
  }, [props, setPageState]);
}
