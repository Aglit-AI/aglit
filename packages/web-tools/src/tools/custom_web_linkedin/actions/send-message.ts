type OpenMessageOverlay = (windowId: string) => Promise<unknown>;
type SendMessage = (windowId: string, messageText: string) => Promise<unknown>;
type Sleep = (ms: number) => Promise<void>;

export const runSendMessageAction = async (
  windowId: string,
  messageText: string | undefined,
  shouldOpenMessageOverlay: boolean,
  openMessageOverlay: OpenMessageOverlay,
  sendMessage: SendMessage,
  sleep: Sleep,
  overlayWaitMs: number
): Promise<unknown> => {
  if (!messageText) throw new Error('messageText is required for send_message action.');
  if (!shouldOpenMessageOverlay) return sendMessage(windowId, messageText);
  const opened = await openMessageOverlay(windowId);
  await sleep(overlayWaitMs);
  const sent = await sendMessage(windowId, messageText);
  return { ...(opened as Record<string, unknown>), ...(sent as Record<string, unknown>) };
};
