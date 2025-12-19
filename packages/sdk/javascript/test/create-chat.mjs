import { Configuration, ChatsApi } from '../generated/desktop/src/index.js';

async function main() {
  const cfg = new Configuration();
  const baseOverride =
    process.env.AGLIT_DESKTOP_BASE_URL ||
    (process.env.SERVER_PORT || process.env.PORT
      ? `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT}`
      : null);
  if (baseOverride) cfg.basePath = baseOverride;

  const api = new ChatsApi(cfg);
  const resp = await api.createChat({
    agentId: 'root-agent',
    initialText: 'Hello from @aglit-ai/sdk-javascript test',
  });
  console.log('chat id', resp.data?.chat?.id);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
