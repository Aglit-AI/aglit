type AskResult = {
  sent: boolean;
  message?: string;
  error?: string;
  [key: string]: unknown;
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
  const { sent, message, ...rest } = askResult;
  return {
    success: sent,
    sentMessage: message,
    ...rest,
  };
};
