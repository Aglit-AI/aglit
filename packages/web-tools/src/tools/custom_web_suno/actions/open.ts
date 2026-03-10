type CheckSunoLoginState = (
  windowId: string
) => Promise<{ loggedOut: boolean; reason?: string | undefined }>;

export const runOpenAction = async (windowId: string, checkSunoLoginState: CheckSunoLoginState) => {
  const loginState = await checkSunoLoginState(windowId).catch(() => ({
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
