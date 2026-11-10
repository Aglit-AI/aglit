import type { ChildProcessWithoutNullStreams } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { Worker } from 'worker_threads';

// The pinned upstream module resolves argv[1] even when imported. Electron can
// put --computer-use there. Import in an isolated worker with a real entry file;
// never change the shared Electron process's arguments or patch the dependency.
const SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
process.argv[1] = workerData.entry;
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const child = new EventEmitter();
child.stdout = new PassThrough();
child.stderr = new PassThrough();
child.stdin = new Writable({write(bytes, encoding, done) {
  parentPort.postMessage({type:'write', bytes}); done();
}});
child.kill = signal => parentPort.postMessage({type:'kill', signal});
const ready = import(workerData.replUrl).then(({JsonLinePeer}) => new JsonLinePeer({child}));
ready.catch(() => {});
parentPort.on('message', async message => {
  if(message.type==='stdout' || message.type==='stderr') {
    child[message.type].write(Buffer.from(message.bytes)); return;
  }
  if(message.type==='exit') { child.emit('exit', message.code, message.signal); return; }
  if(message.type!=='request') return;
  try {
    const peer = await ready;
    const result = message.method==='initialize'
      ? await peer.initialize()
      : await peer.request(message.method, message.params, message.timeout);
    parentPort.postMessage({type:'result', id:message.id, result});
  } catch(error) {
    parentPort.postMessage({type:'result', id:message.id, error:error.message});
  }
});
`;

export function createOpenComputerPeer(replUrl: string, child: ChildProcessWithoutNullStreams) {
  const worker = new Worker(SOURCE, {
    eval: true, workerData: {replUrl,
      entry: path.join(path.dirname(fileURLToPath(replUrl)), 'open-computer-use-kernel.mjs')},
  });
  let nextId = 0;
  let closed = false;
  let failure: Error | undefined;
  const pending = new Map<number, {resolve(value: any): void; reject(error: Error): void}>();
  const fail = (error: Error) => {
    failure = error;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  const stdout = (bytes: Buffer) => { if (!closed) worker.postMessage({type:'stdout', bytes}); };
  const stderr = (bytes: Buffer) => { if (!closed) worker.postMessage({type:'stderr', bytes}); };
  const exited = (code: number | null, signal: NodeJS.Signals | null) => {
    if (!closed) worker.postMessage({type:'exit', code, signal});
  };
  child.stdout.on('data', stdout);
  child.stderr.on('data', stderr);
  child.stdin.on('error', fail);
  child.on('error', fail);
  child.on('exit', exited);
  worker.on('error', fail);
  worker.on('exit', () => fail(Error('Native Computer Use peer worker closed.')));
  worker.on('message', message => {
    if (closed) return;
    if (message.type === 'write') {
      child.stdin.write(Buffer.from(message.bytes), error => { if (error) fail(error); });
    } else if (message.type === 'kill') {
      // Upstream timeout ends this exact child; it must never reopen/replay.
      if (message.signal === 'SIGTERM' || message.signal === 'SIGKILL') child.kill(message.signal);
    } else if (message.type === 'result') {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      message.error ? request.reject(Error(message.error)) : request.resolve(message.result);
    }
  });
  const request = (method: string, params = {}, timeout?: number): Promise<any> => {
    if (closed) return Promise.reject(Error('Native Computer Use peer is closed.'));
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, {resolve, reject});
      worker.postMessage({type:'request', id, method, params, timeout});
    });
  };
  return {
    initialize: () => request('initialize'),
    request,
    close() {
      if (closed) return;
      closed = true;
      fail(Error('Native Computer Use peer is closed.'));
      child.stdout.off('data', stdout);
      child.stderr.off('data', stderr);
      child.off('exit', exited);
      void worker.terminate();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
        timer.unref();
        child.once('close', () => clearTimeout(timer));
        child.kill('SIGTERM');
      }
    },
  };
}
