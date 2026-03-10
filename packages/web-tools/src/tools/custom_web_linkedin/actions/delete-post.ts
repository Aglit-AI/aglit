type OpenPostMenu = (windowId: string) => Promise<unknown>;
type ClickDeletePost = (windowId: string) => Promise<unknown>;
type ConfirmDeletePost = (windowId: string) => Promise<unknown>;
type Sleep = (ms: number) => Promise<void>;

export const runDeletePostAction = async (
  windowId: string,
  confirmDelete: boolean,
  openPostMenu: OpenPostMenu,
  clickDeletePost: ClickDeletePost,
  confirmDeletePost: ConfirmDeletePost,
  sleep: Sleep
): Promise<unknown> => {
  const menu = await openPostMenu(windowId);
  await sleep(700);
  const deleteClick = await clickDeletePost(windowId);
  const confirm = confirmDelete ? (await sleep(700), await confirmDeletePost(windowId)) : undefined;
  return {
    ...(menu as Record<string, unknown>),
    ...(deleteClick as Record<string, unknown>),
    ...(confirm ? (confirm as Record<string, unknown>) : {}),
  };
};
