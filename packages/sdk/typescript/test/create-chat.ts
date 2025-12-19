import { Configuration, ChatsApi, CreateChatRequest } from '../generated/desktop';

async function main() {
  const cfg = new Configuration();
  const baseOverride =
    process.env.AGLIT_DESKTOP_BASE_URL ??
    (process.env.SERVER_PORT || process.env.PORT
      ? `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT}`
      : null);
  if (baseOverride) cfg.basePath = baseOverride;

  const api = new ChatsApi(cfg);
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
