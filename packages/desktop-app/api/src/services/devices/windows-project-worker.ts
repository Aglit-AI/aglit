import { parentPort, workerData } from 'node:worker_threads';
import { connectPrivateSshStream, type PrivateStreamRequest } from '../remote/private-ssh-stream';
import { mapWindowsProject } from './windows-project-volume';
import type { WindowsProject } from './windows-project-transport';

const port = parentPort!;
async function run({ request, project }: { request: PrivateStreamRequest; project: WindowsProject }) {
  let stopped = false;
  let disconnect: (() => void) | undefined;
  const close = () => { stopped = true; disconnect?.(); };
  let verifiedAt = performance.now();
  port.on('message', message => {
    if (message === 'close') close();
    if (message === 'verified') verifiedAt = performance.now();
  });
  port.once('close', close);
  // The main process signs the one-use request and continues to check identity.
  // Never send credentials or a signed URL back in worker diagnostics.
  const { socket, stream } = await connectPrivateSshStream(request).catch((error: NodeJS.ErrnoException) => {
    // Preserve a retryable signal without forwarding the signed URL or classifying
    // certificate and authorization errors as connectivity failures.
    if (error?.message === 'Opening handshake has timed out' ||
        ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error?.code ?? ''))
      throw Error('Project stream disconnected');
    throw error;
  });
  disconnect = () => socket.terminate();
  if (stopped) { disconnect(); return; }
  const heartbeat = setInterval(() => {
    // Never keep a detached channel alive indefinitely without its owner.
    if (stopped) return;
    if (performance.now() - verifiedAt > 30_000) {
      port.postMessage({ event: 'owner-heartbeat-expired' });
      close();
    }
    else if (socket.readyState === socket.OPEN) socket.ping();
  }, 5000);
  try {
    const volume = await mapWindowsProject(stream, project.share, project.user, project.password);
    if (!stopped) port.postMessage({ directory: volume.directory });
    else volume.close();
    await volume.closed;
  } finally {
    clearInterval(heartbeat);
    disconnect();
  }
}

void run(workerData).catch(error => {
  const reason = error instanceof Error ? error.message : '';
  const safe = reason === 'Opening this project requires the Windows SMB client with alternate TCP port support (Windows 11 24H2 or later).' ||
    /^(Windows SMB mapping timed out|Windows could not connect the encrypted project share( \(Windows error (\d{1,6}|0x[A-F0-9]{8})\))?|Project stream disconnected)$/.test(reason);
  port.postMessage({ error: safe ? reason : 'Windows project connection failed' });
}).finally(() => port.close());
