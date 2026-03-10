type OpenPostComposer = (windowId: string) => Promise<unknown>;
type SubmitPost = (windowId: string, postText: string) => Promise<unknown>;
type Sleep = (ms: number) => Promise<void>;

export const runMakePostAction = async (
  windowId: string,
  postText: string | undefined,
  openPostComposer: OpenPostComposer,
  submitPost: SubmitPost,
  sleep: Sleep,
  waitMs: number
): Promise<unknown> => {
  if (!postText) throw new Error('postText is required for make_post action.');
  const opened = await openPostComposer(windowId);
  await sleep(waitMs);
  const submitted = await submitPost(windowId, postText);
  return { ...(opened as Record<string, unknown>), ...(submitted as Record<string, unknown>) };
};
