import type { NextFunction, Request, Response } from 'express';
import {
  createRemoteWorkerApiGate,
  getVerifiedRemoteWorkerEmail,
  isPublicRemoteHealthProbe,
} from './remote-worker-api-gate';

function request(method: string, path: string, host = 'device-api.aglit.ai'): Request {
  return {
    method,
    path,
    headers: { host },
  } as Request;
}

describe('remote worker API gate', () => {
  it.each(['localhost', '127.0.0.1', 'agent.localhost'])(
    'does not accept a spoofed loopback Host header (%s)',
    host => {
      const verify = jest.fn().mockReturnValue({ ok: false });
      const next = jest.fn() as NextFunction;
      createRemoteWorkerApiGate(verify)(
        request('GET', '/workspaces', host),
        {} as Response,
        next
      );

      expect(verify).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    }
  );

  it('records the verified identity and continues', () => {
    const req = request('GET', '/workspaces');
    const next = jest.fn() as NextFunction;
    createRemoteWorkerApiGate(() => ({ ok: true, remoteUserEmail: 'user@example.com' }))(
      req,
      {} as Response,
      next
    );

    expect((req as Request & { remoteWorkerUserEmail?: string }).remoteWorkerUserEmail).toBe(
      'user@example.com'
    );
    expect(getVerifiedRemoteWorkerEmail(req)).toBe('user@example.com');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not infer a verified identity from client-controlled headers', () => {
    const req = request('POST', '/system/remote-desktop/realtime/publisher/orchestrate');
    req.headers['x-aglit-remote-auth-user-email'] = 'attacker@example.com';

    expect(getVerifiedRemoteWorkerEmail(req)).toBeNull();
  });

  it.each([
    ['GET', '/health', true],
    ['HEAD', '/health', true],
    ['GET', '/remote-access/api/health', true],
    ['POST', '/health', false],
    ['GET', '/workspaces', false],
  ])('classifies %s %s as public=%s', (method, path, expected) => {
    expect(isPublicRemoteHealthProbe(request(method, path))).toBe(expected);
  });
});
