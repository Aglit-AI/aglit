type CollectMessageThreads = () => Promise<unknown>;

export const runViewMessagesAction = async (collectMessageThreads: CollectMessageThreads) =>
  collectMessageThreads();
