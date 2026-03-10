type ClickContinueWithGoogleButton = (windowId: string) => Promise<unknown>;

export const runClickContinueWithGoogleAction = async (
  windowId: string,
  clickContinueWithGoogleButton: ClickContinueWithGoogleButton
) => clickContinueWithGoogleButton(windowId);
