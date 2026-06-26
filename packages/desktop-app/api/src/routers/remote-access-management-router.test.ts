import 'reflect-metadata';

import express from 'express';

jest.mock('mime', () => ({
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    if (type === 'json') {
      return 'application/json';
    }
    if (type === 'form' || type === 'urlencoded' || type === 'form-data') {
      return 'application/x-www-form-urlencoded';
    }
    return 'application/octet-stream';
  },
  getExtension: () => null,
}));

const request = require('supertest') as any;

const streamWeb = require('node:stream/web') as {
  ReadableStream?: typeof globalThis.ReadableStream;
  WritableStream?: typeof globalThis.WritableStream;
  TransformStream?: typeof globalThis.TransformStream;
};
const workerThreads = require('node:worker_threads') as {
  MessagePort?: typeof globalThis.MessagePort;
  MessageChannel?: typeof globalThis.MessageChannel;
};
if (typeof globalThis.ReadableStream === 'undefined' && streamWeb.ReadableStream) {
  (globalThis as any).ReadableStream = streamWeb.ReadableStream;
}
if (typeof globalThis.WritableStream === 'undefined' && streamWeb.WritableStream) {
  (globalThis as any).WritableStream = streamWeb.WritableStream;
}
if (typeof globalThis.TransformStream === 'undefined' && streamWeb.TransformStream) {
  (globalThis as any).TransformStream = streamWeb.TransformStream;
}
if (typeof globalThis.MessagePort === 'undefined' && workerThreads.MessagePort) {
  (globalThis as any).MessagePort = workerThreads.MessagePort;
}
if (typeof globalThis.MessageChannel === 'undefined' && workerThreads.MessageChannel) {
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}

const storedRecords = new Map<string, unknown>();
const mockStorageManager = {
  get: jest.fn(async (_database: string, key: string) => storedRecords.get(key) ?? null),
  put: jest.fn(async (_database: string, key: string, value: unknown) => {
    storedRecords.set(key, value);
  }),
};

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token === 'FileStorageManager' || token === 'StorageManager') {
        return mockStorageManager;
      }
      return {};
    }),
    isRegistered: jest.fn(() => false),
    register: jest.fn(),
    registerSingleton: jest.fn(),
    resolveAll: jest.fn(() => []),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

const { createRemoteAccessManagementRouter } = require('./remote-access-management-router') as {
  createRemoteAccessManagementRouter: typeof import('./remote-access-management-router').createRemoteAccessManagementRouter;
};

describe('remote-access-management-router snapshots', () => {
  beforeEach(() => {
    storedRecords.clear();
    jest.clearAllMocks();
  });

  const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/remote-access',
      createRemoteAccessManagementRouter({
        mode: 'rest',
        prefix: 'remote-access',
        vmProxyDefault: false,
      })
    );
    return app;
  };

  it('persists and returns remote taskboard snapshots by device and workspace', async () => {
    const app = createApp();
    const snapshot = {
      columns: [{ id: 'todo', title: 'Todo' }],
      cards: [{ id: 'task-1', title: 'Restore agent settings', status: 'todo' }],
      savedAt: 12345,
    };

    const putResponse = await request(app)
      .put('/remote-access/api/snapshots/device-1/workspace-1/taskboard')
      .send({ snapshot });

    expect(putResponse.status).toBe(200);
    expect(putResponse.body).toEqual({ success: true, savedAt: 12345 });
    expect(mockStorageManager.put).toHaveBeenCalledWith(
      'remote-access/snapshots',
      'device-1__workspace-1__taskboard',
      { snapshot, savedAt: 12345 }
    );

    const getResponse = await request(app).get(
      '/remote-access/api/snapshots/device-1/workspace-1/taskboard'
    );

    expect(getResponse.status).toBe(200);
    expect(getResponse.body).toEqual({ success: true, snapshot, savedAt: 12345 });
  });

  it('rejects unsupported snapshot kinds', async () => {
    const app = createApp();

    const response = await request(app)
      .put('/remote-access/api/snapshots/device-1/workspace-1/profile')
      .send({ snapshot: {} });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('invalid_snapshot_kind');
  });
});
