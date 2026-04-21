import 'reflect-metadata';

import { bootstrapServices } from '../src/bootstrap';
import { startRemoteAccessServer } from '../src/remote-access-server';

async function main(): Promise<void> {
  if (!(process.env.SERVER_PORT || '').trim()) {
    process.env.SERVER_PORT = '49217';
  }
  const port = Number.parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  const host = process.env.REMOTE_ACCESS_HOST || '127.0.0.1';

  await bootstrapServices({ skipWarmup: true });
  await startRemoteAccessServer({ port, host });
  console.log(`[remote-access-local] listening on http://${host}:${port}`);
}

main().catch(error => {
  console.error('[remote-access-local] failed to start:', error);
  process.exit(1);
});
