import { ChatsApi, CreateChatRequest, createIpcConfiguration } from '../generated/desktop';

async function main() {
  const api = new ChatsApi(createIpcConfiguration());
  const body: CreateChatRequest = {
    agentId: 'root-agent',
    initialText: 'Hello from @aglit-ai/sdk-typescript test',
  };
  const resp = await api.createChat(body);
  console.log('chat id', resp.data?.chat?.id);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
