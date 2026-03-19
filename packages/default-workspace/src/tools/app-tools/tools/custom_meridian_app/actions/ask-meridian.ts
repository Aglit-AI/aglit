type AskResult = {
  sent: boolean;
  message?: string;
  error?: string;
};

type AskMeridianActionArgs<Input> = {
  input: Input;
  askMeridian: (input: Input) => Promise<AskResult>;
};

export const runAskMeridianAction = async <Input>({
  input,
  askMeridian,
}: AskMeridianActionArgs<Input>): Promise<Record<string, unknown>> => {
  const askResult = await askMeridian(input);
  return {
    success: askResult.sent,
    sentMessage: askResult.message,
    error: askResult.error,
  };
};
