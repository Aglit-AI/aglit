type SendResult = {
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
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
  return {
    success: sendResult.sent,
    sentMessage: sendResult.message,
    aiReply: sendResult.aiReply,
    error: sendResult.error,
  };
};
