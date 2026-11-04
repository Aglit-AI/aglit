import { flushSync } from 'react-dom';

const CHAT_TRANSITION_CLASS = 'aglit-chat-view-transition';

type ViewTransition = { finished: Promise<unknown> };
type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void | Promise<void>) => ViewTransition;
};

export const chatPresentationTransitionName = (sessionId: string): string =>
  `aglit-chat-${sessionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-')}`;

export const desktopStreamTransitionName = (sessionId: string): string =>
  `aglit-stream-${sessionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-')}`;

/** Morph the compact and routed production shells around the reusable WebRTC viewer. */
export const runChatPresentationTransition = (
  update: () => void,
  documentRef: Document | null = typeof document === 'undefined' ? null : document
): void => {
  const transitionDocument = documentRef as ViewTransitionDocument | null;
  if (!transitionDocument?.startViewTransition || !documentRef?.documentElement) {
    update();
    return;
  }

  documentRef.documentElement.classList.add(CHAT_TRANSITION_CLASS);
  let updateCommitted = false;
  const commitUpdate = () => {
    updateCommitted = true;
    flushSync(update);
  };
  let transition: ViewTransition;
  try {
    transition = transitionDocument.startViewTransition(commitUpdate);
  } catch {
    if (!updateCommitted) {
      commitUpdate();
    }
    documentRef.documentElement.classList.remove(CHAT_TRANSITION_CLASS);
    return;
  }
  void transition.finished
    .catch(() => undefined)
    .finally(() => {
      documentRef.documentElement.classList.remove(CHAT_TRANSITION_CLASS);
    });
};
