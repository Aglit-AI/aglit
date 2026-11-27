import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const CONTROL_TIMEOUT_MS = 3_000;
const MAX_PENDING_REQUESTS = 32;

type ControlReply = {
  id?: string;
  ready?: boolean;
  endpoint?: string;
  ok?: boolean;
  username?: string;
  credential?: string;
};

type ControlRequest =
  | { operation: 'issue'; sessionId: string; expiresAt: number }
  | { operation: 'permit-peer'; sessionId: string; peer: string }
  | { operation: 'revoke'; sessionId: string };

export type RemoteDesktopTurnCredentials = { username: string; credential: string };

export function startRemoteDesktopTurnProcess(executable: string) {
  const child = spawn(executable, ['--auto'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<string, (reply: ControlReply | null) => void>();
  let stopped = false;
  let finishReady: (endpoint: string | null) => void = () => {};
  const ready = new Promise<string | null>(resolve => { finishReady = resolve; });
  const startupTimeout = setTimeout(() => stop(), CONTROL_TIMEOUT_MS);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(startupTimeout);
    finishReady(null);
    for (const finish of pending.values()) finish(null);
    reader.close();
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }

  child.once('error', stop);
  child.once('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.on('error', stop);
  reader.on('line', line => {
    if (stopped) return;
    let reply: ControlReply;
    try {
      reply = JSON.parse(line);
      if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean') throw new Error();
    } catch {
      stop();
      return;
    }
    if (reply.ready === true && reply.ok && typeof reply.endpoint === 'string') {
      clearTimeout(startupTimeout);
      finishReady(reply.endpoint);
    } else if (typeof reply.id === 'string') {
      pending.get(reply.id)?.(reply);
    }
  });

  async function request(payload: ControlRequest): Promise<ControlReply | null> {
    if (!await ready || stopped || pending.size >= MAX_PENDING_REQUESTS) return null;
    const id = randomUUID();
    return new Promise(resolve => {
      const timeout = setTimeout(stop, CONTROL_TIMEOUT_MS);
      pending.set(id, reply => {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(reply);
      });
      child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  return {
    ready,
    stop,
    isRunning: () => !stopped,
    async issue(sessionId: string, expiresAt: number): Promise<RemoteDesktopTurnCredentials | null> {
      const reply = await request({ operation: 'issue', sessionId, expiresAt });
      return reply?.ok && typeof reply.username === 'string' && typeof reply.credential === 'string'
        ? { username: reply.username, credential: reply.credential }
        : null;
    },
    async permitPeer(sessionId: string, peer: string): Promise<boolean> {
      return (await request({ operation: 'permit-peer', sessionId, peer }))?.ok === true;
    },
    async revoke(sessionId: string): Promise<void> {
      if (!(await request({ operation: 'revoke', sessionId }))?.ok) stop();
    },
  };
}
