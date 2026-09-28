type ViewAppActionArgs<Input> = {
  input: Input;
  viewMuseScore: (input: Input) => Promise<{
    view?: { indexPath?: string; indexUri?: string; windowId?: string };
    message?: string;
  }>;
};

export const runViewAppAction = async <Input>({
  input,
  viewMuseScore,
}: ViewAppActionArgs<Input>): Promise<Record<string, unknown>> => {
  const view = await viewMuseScore(input);
  return {
    view: view.view,
    streamUpdated: Boolean(view.view),
    streamMessage: view.message,
    message: view.message || 'MuseScore view captured.',
    handledViewAction: true,
  };
};
