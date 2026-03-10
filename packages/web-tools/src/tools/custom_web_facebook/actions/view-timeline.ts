type CollectTimelinePosts = () => Promise<unknown>;

export const runViewTimelineAction = async (collectTimelinePosts: CollectTimelinePosts) =>
  collectTimelinePosts();
