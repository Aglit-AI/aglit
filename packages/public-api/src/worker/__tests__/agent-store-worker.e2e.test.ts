import { describe, expect, it } from '@jest/globals';
import app from '../agent-store-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const SYSTEM_OWNER_ID = '00000000-0000-0000-0000-000000000000';

const createEnv = () => ({
  AGENT_STORE: createInMemoryKV(),
  ENVIRONMENT: 'test',
});

const createArchive = (bytes: number[] = [1, 2, 3, 4]): ArrayBuffer =>
  Uint8Array.from(bytes).buffer;

const archiveKey = (userId: string, agentId: string) => `agent-archive:${userId}:${agentId}`;
const infoKey = (userId: string, agentId: string) => `agent-info:${userId}:${agentId}`;
const indexKey = (agentId: string) => `agent-index:${agentId}`;

describe('Agent store worker', () => {
  it('returns health status', async () => {
    const response = await app.request('/health', { method: 'GET' }, createEnv());

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { status?: string };
    expect(payload.status).toBe('healthy');
  });

  it('rejects empty agent id lookups', async () => {
    const response = await app.request('/agents/%20', { method: 'GET' }, createEnv());

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Bad Request');
  });

  it('serves system-owned archives when no index entry exists', async () => {
    const env = createEnv();
    const archive = createArchive();
    await env.AGENT_STORE.put(archiveKey(SYSTEM_OWNER_ID, 'agent-123'), archive, {
      metadata: {
        contentType: 'application/octet-stream',
        uploadedAt: '2024-01-01T00:00:00.000Z',
        filename: 'agent-123.zip',
      },
    });

    const response = await app.request('/agents/agent-123', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="agent-123.zip"');
    expect(response.headers.get('X-Uploaded-At')).toBe('2024-01-01T00:00:00.000Z');
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body).toEqual(new Uint8Array(archive));
  });

  it('serves archives for indexed user-owned agents', async () => {
    const env = createEnv();
    await env.AGENT_STORE.put(
      indexKey('agent-456'),
      JSON.stringify({ userId: 'user-999', publishedAt: '2024-02-02T00:00:00.000Z' })
    );
    const archive = createArchive([9, 8, 7]);
    await env.AGENT_STORE.put(archiveKey('user-999', 'agent-456'), archive, {
      metadata: { contentType: 'application/zip' },
    });

    const response = await app.request('/agents/agent-456', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/zip');
  });

  it('returns 404 when the archive is missing', async () => {
    const response = await app.request('/agents/missing-agent', { method: 'GET' }, createEnv());

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Not Found');
  });

  it('returns agent info payload for indexed agents', async () => {
    const env = createEnv();
    await env.AGENT_STORE.put(
      indexKey('agent-info-1'),
      JSON.stringify({ userId: 'user-123', publishedAt: '2024-02-02T00:00:00.000Z' })
    );
    await env.AGENT_STORE.put(
      infoKey('user-123', 'agent-info-1'),
      JSON.stringify({ id: 'agent-info-1', name: 'Agent Info' })
    );

    const response = await app.request('/agents/agent-info-1/info', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { id?: string; name?: string };
    expect(payload.id).toBe('agent-info-1');
    expect(payload.name).toBe('Agent Info');
  });

  it('returns 404 when agent info is missing', async () => {
    const response = await app.request('/agents/agent-missing/info', { method: 'GET' }, createEnv());

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Not Found');
  });
});
