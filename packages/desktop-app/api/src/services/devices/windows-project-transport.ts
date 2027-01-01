import { recheckProjectOwner } from '../remote/project-owner-check';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { PrivateStreamRequest } from '../remote/private-ssh-stream';

export type WindowsProject = { share: string; user: string; password: string };
type Volume = { directory: string; close: () => void; closed: Promise<void> };

// Accept only the root of the worker's isolated share, never an arbitrary UNC.
export function isProjectUnc(directory: string, share: string) {
  const match = /^\\\\(?:aglit-project-[a-f0-9]{16}\.localhost|(?:0{1,4}-){7}0{0,3}1\.ipv6-literal\.net)\\([a-f0-9-]{36})\\?$/.exec(directory);
  return match?.[1] === share && Boolean(match);
}

// Serialize name selection and mapping until Windows owns the new session.
let mappingTail: Promise<void> = Promise.resolve();
function mappingTurn(): Promise<() => void> {
  let release!: () => void;
  const turn = new Promise<void>(resolve => { release = resolve; });
  const previous = mappingTail;
  mappingTail = previous.then(() => turn);
  return previous.then(() => release);
}
function projectWorkerPath(): string {
  const name = 'windows-project-worker.js';
  const dist = process.env.NODE_ENV !== 'production' && process.env.AGLIT_ELECTRON_DIST_DIR;
  const worker = [
    ...(dist && isAbsolute(dist) ? [join(dist, 'desktop-app', 'electron', name)] : []),
    join(__dirname, name).replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked'),
    join(__dirname, name),
    resolve(__dirname, '../../../../dist-electron/desktop-app/electron', name),
  ].find(candidate => existsSync(candidate));
  if (!worker) throw Error('Windows project worker unavailable');
  return worker;
}

// A synchronous file operation on a mapped drive blocks the Desktop event loop.
// Its SMB connection must keep moving even while that caller waits on Windows.
export function startWindowsProject(
  prepare: () => Promise<{ request: PrivateStreamRequest; project: WindowsProject }>, identity: () => Promise<unknown>,
) {
  let worker: Worker | undefined;
  let stopping = false;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const terminate = () => {
    stopping = true;
    worker?.postMessage('close');
  };
  const ready = (async (): Promise<Volume> => {
    const release = await mappingTurn();
    try {
      if (stopping) throw Error('Project mount cancelled');
      // Open the tunnel only now: the source closes one that is not claimed within 30 s, so
      // tunnels opened before this turn expired in the queue and every pass opened them again.
      const { request, project } = await prepare();
      if (stopping) throw Error('Project mount cancelled');
      return await new Promise<Volume>((resolveVolume, reject) => {
        const active = worker = new Worker(projectWorkerPath(), { workerData: { request, project } });
        const started = performance.now();
        let mounted = false;
        const report = (reason: string) => console.warn('[Project Sync] Windows share closed', {
          projectId: project.share, reason, mounted, elapsedMs: Math.round(performance.now() - started),
        });
        let checking = false;
        const check = setInterval(() => {
          if (checking || stopping) return;
          checking = true;
          const proof = mounted ? recheckProjectOwner(identity, () => !stopping) : identity();
          void proof.then(() => {
            if (!stopping) active.postMessage('verified');
          }).catch(() => {
            if (!stopping) report('owner-check-failed');
            terminate();
          }).finally(() => { checking = false; });
        }, 5000);
        const timeout = setTimeout(() => {
          terminate();
          reject(Error('Windows project connection timed out'));
        }, 55_000);
        active.on('message', (message: { directory?: string; error?: string; event?: string }) => {
          if (message.event === 'owner-heartbeat-expired') {
            if (!stopping) report(message.event);
            terminate();
            reject(Error('Windows project owner check timed out'));
            return;
          }
          clearTimeout(timeout);
          if (!stopping && message.directory && isProjectUnc(message.directory, project.share)) {
            mounted = true;
            resolveVolume({ directory: message.directory, close: terminate, closed });
          } else {
            terminate();
            reject(Error(message.error || 'Project mount cancelled'));
          }
        });
        active.once('error', () => reject(Error('Windows project worker failed')));
        active.once('exit', () => {
          clearTimeout(timeout);
          clearInterval(check);
          if (mounted && !stopping) report('transport-exit');
          finish();
          reject(Error('Project stream disconnected'));
        });
      });
    } finally {
      if (!worker) finish();
      release();
    }
  })();
  return { ready, closed, terminate };
}
