import express, { Application } from 'express';
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { createSubdomainResolver } from './middleware/subdomain-resolver-middleware.js';
import { createRemoteAccessWebhookRouter } from './routers/remote-access-webhook-router.js';
import { FileStorageManager } from './services/core/file-storage-manager.js';

function ensureCoreDependencies(): void {
  if (!container.isRegistered('StorageManager')) {
    const storageManager = new FileStorageManager();
    container.registerInstance('StorageManager', storageManager);
    container.registerInstance('StorageInterface', storageManager);
    container.registerInstance('FileStorageManager', storageManager);
  }
}

export interface RemoteWebhookServerConfig {
  port?: number;
  host?: string;
}

export function createRemoteWebhookServer(_config: RemoteWebhookServerConfig = {}): Application {
  ensureCoreDependencies();

  const app = express();

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Allow-Credentials': 'false',
    });
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  const subdomainResolver = createSubdomainResolver({ allowLocalhost: true });
  app.use(subdomainResolver);

  app.use(createRemoteAccessWebhookRouter());

  app.get('/health', (_req, res) => {
    res.json({ success: true, service: 'remote-webhook' });
  });

  return app;
}

export function startRemoteWebhookServer(
  config: RemoteWebhookServerConfig = {}
): Promise<{ server: any; port: number }> {
  const { port = parseInt(process.env.REMOTE_WEBHOOK_PORT || '49120', 10), host = '127.0.0.1' } =
    config;

  const app = createRemoteWebhookServer({ port, host });
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve({ server, port }));
    server.on('error', reject);
  });
}
