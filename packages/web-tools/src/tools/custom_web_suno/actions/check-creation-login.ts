type CheckSunoLoginState = (
  windowId: string
) => Promise<{ loggedOut: boolean; reason?: string | undefined }>;

export const assertCreationLoginReady = async (
  action: string,
  windowId: string,
  checkSunoLoginState: CheckSunoLoginState
) => {
  if (action !== 'generate_song' && action !== 'generate_from_audio') return;
  const loginState = await checkSunoLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));
  if (loginState.loggedOut) {
    throw new Error(`not_logged_in_or_blocked:${loginState.reason || 'suno_login_required'}`);
  }
};
