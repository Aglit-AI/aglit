type ChatHistoryResult = {
  history: unknown[];
  error?: string;
};

type GetChatHistoryActionArgs<Input> = {
  input: Input;
  getChatHistory: (input: Input) => Promise<ChatHistoryResult>;
};

export const runGetChatHistoryAction = async <Input>({
  input,
  getChatHistory,
}: GetChatHistoryActionArgs<Input>): Promise<Record<string, unknown>> => {
  const historyResult = await getChatHistory(input);
  return {
    success: true,
    chatHistory: historyResult.history,
    error: historyResult.error,
  };
};
