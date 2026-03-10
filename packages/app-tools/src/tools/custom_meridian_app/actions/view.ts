type ViewResult = {
  windowId?: string;
  elements: unknown[];
  chatInput?: unknown;
  sendButton?: unknown;
  indexPath?: string;
  indexUri?: string;
};

type ViewActionArgs<Input> = {
  input: Input;
  viewApp: (input: Input) => Promise<ViewResult>;
};

export const runViewAction = async <Input>({
  input,
  viewApp,
}: ViewActionArgs<Input>): Promise<Record<string, unknown>> => {
  const viewResult = await viewApp(input);
  return {
    success: true,
    windowId: viewResult.windowId,
    elements: viewResult.elements.slice(0, 50),
    chatInput: viewResult.chatInput,
    sendButton: viewResult.sendButton,
    indexPath: viewResult.indexPath,
    indexUri: viewResult.indexUri,
    elementCount: viewResult.elements.length,
  };
};
