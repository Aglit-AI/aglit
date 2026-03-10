type SignInAssistInput = {
  continueUrl?: string;
};

type RunSignInAssist<TInput extends SignInAssistInput> = (
  input: TInput,
  windowId: string,
  continueUrl: string
) => Promise<unknown>;

export const runSignInAssistAction = async <TInput extends SignInAssistInput>(
  input: TInput,
  windowId: string,
  runSignInAssist: RunSignInAssist<TInput>
) => runSignInAssist(input, windowId, input.continueUrl || 'https://grok.com');
