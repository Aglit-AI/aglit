type SendResult = {
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
  [key: string]: unknown;
};

type SendMessageActionArgs<Input> = {
  input: Input;
  sendMessage: (input: Input) => Promise<SendResult>;
};

export const runSendMessageAction = async <Input>({
  input,
  sendMessage,
}: SendMessageActionArgs<Input>): Promise<Record<string, unknown>> => {
  const sendResult = await sendMessage(input);
  const { sent, message, ...rest } = sendResult;
  return {
    success: sent,
    sentMessage: message,
    ...rest,
  };
};
