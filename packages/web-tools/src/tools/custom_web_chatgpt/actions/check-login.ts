export type ChatgptLoginState = {
  loggedOut: boolean;
  reason?: string;
};

export type ReadChatgptLoginState = (windowId: string) => Promise<ChatgptLoginState>;

export const runCheckLoginAction = async (
  windowId: string,
  readLoginState: ReadChatgptLoginState
) => {
  const loginState = await readLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: 'login_state_unavailable',
  }));
  return {
    loggedOut: loginState.loggedOut,
    loginReason: loginState.reason || null,
    ready: !loginState.loggedOut,
    needsLogin: loginState.loggedOut,
  };
};
