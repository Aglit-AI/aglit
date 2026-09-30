/// <reference types="jest" />
/** @jest-environment node */
import { generateKeyPairSync, sign, verify } from 'crypto';
import { createServer, request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
import {
  buildLocalModelDispatchSigningInput,
  type LocalModelSessionGrant,
} from '../../model-proxy-service/src/local-model-dispatch-contract';
import { LocalInferenceDispatch, LocalInferenceDispatchDenied } from './local-inference-dispatch';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const grant: LocalModelSessionGrant = {
  ownerId: 'owner',
  sessionId: 'session',
  provider: 'codex',
  accountId: 'protected-account',
  model: 'gpt-6-astra',
  expiresAt: 120000,
};
const request = () => ({
  ownerId: 'owner',
  sessionId: 'session',
  grantId: 'grant',
  path: '/v1/responses' as const,
  body: Buffer.from(JSON.stringify({ model: grant.model })),
});

describe('held local inference dispatch', () => {
  let dispatch: LocalInferenceDispatch;
  let resolveGrant: jest.Mock;
  let signer: jest.Mock;
  beforeEach(() => {
    resolveGrant = jest.fn(() => ({ ...grant }));
    signer = jest.fn(canonical => sign('RSA-SHA256', Buffer.from(canonical), keys.privateKey));
    dispatch = new LocalInferenceDispatch({ resolveGrant, sign: signer, now: () => 1000 });
  });
  afterEach(() => {
    dispatch.dispose();
    jest.useRealTimers();
  });

  it('denies missing signer, unknown fields and unsupported paths before resolving grants', async () => {
    const unavailable = new LocalInferenceDispatch({ resolveGrant });
    await expect(unavailable.prepare(request())).rejects.toBeInstanceOf(
      LocalInferenceDispatchDenied
    );
    unavailable.dispose();
    await expect(
      dispatch.prepare({ ...request(), credential: 'forbidden' } as any)
    ).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    await expect(dispatch.prepare({ ...request(), path: '/health' } as any)).rejects.toBeInstanceOf(
      LocalInferenceDispatchDenied
    );
    expect(resolveGrant).not.toHaveBeenCalled();
    expect(signer).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...grant, ownerId: 'other' },
    { ...grant, sessionId: 'other' },
    { ...grant, model: 'other' },
    { ...grant, expiresAt: 1000 },
    { ...grant, expiresAt: 301001 },
    { ...grant, expiresAt: NaN },
    { ...grant, provider: 'claude' },
    { ...grant, accountId: '' },
  ])('denies missing, mismatched or invalid authoritative grants (%#)', async value => {
    resolveGrant.mockReturnValue(value);
    await expect(dispatch.prepare(request())).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    expect(signer).not.toHaveBeenCalled();
  });

  it('signs the shared canonical bytes with a fresh nonce and snapshots the body before resolution', async () => {
    const input = request();
    const pending = dispatch.prepare(input);
    input.body.fill(0);
    const first = await pending;
    const second = await dispatch.prepare(request());
    const h = first.headers;
    expect(Date.parse(h['x-aglit-request-timestamp'])).toBe(1000);
    const canonical = buildLocalModelDispatchSigningInput({
      method: 'POST',
      path: '/v1/responses',
      body: first.body,
      ownerId: 'owner',
      sessionId: 'session',
      grantId: 'grant',
      timestamp: h['x-aglit-request-timestamp'],
      nonce: h['x-aglit-request-nonce'],
      workerId: h['x-aglit-worker-id'],
    }).canonical;
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(canonical),
        keys.publicKey,
        Buffer.from(h['x-aglit-request-signature'], 'base64')
      )
    ).toBe(true);
    expect(second.headers['x-aglit-request-nonce']).not.toBe(h['x-aglit-request-nonce']);
    expect(JSON.parse(first.body.toString()).model).toBe(grant.model);
    first.release();
    second.release();
  });

  it('burns revocation while asynchronous grant resolution is pending', async () => {
    let complete!: (value: LocalModelSessionGrant) => void;
    resolveGrant.mockReturnValue(
      new Promise(resolve => {
        complete = resolve;
      })
    );
    const pending = dispatch.prepare(request());
    dispatch.revoke('grant');
    complete(grant);
    await expect(pending).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    expect(signer).not.toHaveBeenCalled();
  });

  it('aborts every active lease for a revoked grant and denies its reuse', async () => {
    const first = await dispatch.prepare(request());
    const second = await dispatch.prepare(request());
    dispatch.revoke('grant');
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    await expect(dispatch.prepare(request())).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    first.release();
    second.release();
  });

  it('expires active leases and releases finished leases without affecting other grants', async () => {
    jest.useFakeTimers();
    const done = await dispatch.prepare(request());
    done.release();
    const active = await dispatch.prepare({ ...request(), grantId: 'other' });
    jest.advanceTimersByTime(119000);
    expect(done.signal.aborted).toBe(false);
    expect(active.signal.aborted).toBe(true);
    active.release();
  });

  it('fails closed on resolver/signing failure and aborts leases on shutdown', async () => {
    resolveGrant.mockRejectedValueOnce(new Error('private detail'));
    await expect(dispatch.prepare(request())).rejects.toThrow(
      'Local inference dispatch unavailable'
    );
    signer.mockImplementationOnce(() => {
      throw new Error('protected key unavailable');
    });
    await expect(dispatch.prepare(request())).rejects.toThrow(
      'Local inference dispatch unavailable'
    );
    const lease = await dispatch.prepare(request());
    dispatch.dispose();
    expect(lease.signal.aborted).toBe(true);
    await expect(dispatch.prepare(request())).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    lease.release();
  });

  it('bounds outstanding requests and restores capacity after release', async () => {
    const leases = [];
    for (let i = 0; i < 32; i++) leases.push(await dispatch.prepare(request()));
    await expect(dispatch.prepare(request())).rejects.toBeInstanceOf(LocalInferenceDispatchDenied);
    leases[0].release();
    const replacement = await dispatch.prepare(request());
    replacement.release();
    for (const lease of leases) lease.release();
  });

  it('cuts off a real loopback streaming HTTP connection when its grant is revoked', async () => {
    // Supporting transport test only: this is not a customer provider/guest E2E.
    let closed!: () => void;
    const observedClose = new Promise<void>(resolve => {
      closed = resolve;
    });
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: started\n\n');
      res.once('close', closed);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const lease = await dispatch.prepare(request());
    try {
      const port = (server.address() as AddressInfo).port;
      let started!: () => void;
      const observedData = new Promise<void>(resolve => {
        started = resolve;
      });
      const client = httpRequest(
        `http://127.0.0.1:${port}/v1/responses`,
        {
          method: 'POST',
          headers: lease.headers,
          signal: lease.signal,
        },
        response => {
          response.on('error', () => {
            /* request error below is the asserted failure */
          });
          response.once('data', started);
        }
      );
      const next = new Promise<Error>(resolve => client.once('error', resolve));
      client.end(lease.body);
      await observedData;
      dispatch.revoke('grant');
      await expect(next).resolves.toMatchObject({ name: 'AbortError' });
      await observedClose;
    } finally {
      lease.release();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
    }
  });
});
