export const chatPresentationTransitionName = (sessionId: string): string =>
  `aglit-chat-${sessionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-')}`;

export const desktopStreamTransitionName = (sessionId: string): string =>
  `aglit-stream-${sessionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-')}`;

/**
 * Swap between the compact and routed chat shells immediately. A View
 * Transition used to morph them, but it froze the page on a snapshot (input
 * and scrolling ignored) while the whole destination rendered synchronously,
 * about 0.2–0.5 s per open on Staging. The reusable WebRTC viewer keeps
 * playing either way.
 */
export const runChatPresentationTransition = (update: () => void): void => {
  update();
};
