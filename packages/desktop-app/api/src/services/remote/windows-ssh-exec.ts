import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { resolveWindowsProcessHelper } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import { PathManager } from '../../utils/path-manager';

// Win32 OpenSSH detaches session workers. Hiding sshd alone still opens a
// console for cmd.exe. For a command-only stream terminate SSH on the already
// authorized socket so we can set CREATE_NO_WINDOW on the shell itself.
// No listener, forwarding, shell, PTY, subsystem or client environment requests.
export function startWindowsSshExec(
  peer: Socket, hostKey: string, username: string, publicKey: string,
  assertCurrent: () => Promise<void>, track: (child: ChildProcess) => void,
) {
  const { Server, utils } = require('ssh2') as typeof import('ssh2');
  const key = utils.parseKey(publicKey);
  if (key instanceof Error || Array.isArray(key) || key.type !== 'ssh-ed25519') throw Error('Invalid SSH command key');
  const helper = resolveWindowsProcessHelper(PathManager.getCanonicalRuntimeRootOrThrow());
  if (!helper) throw Error('Bundled Windows process helper required for SSH commands');
  const server = new Server({ hostKeys: [readFileSync(hostKey)] });
  const close = () => peer.destroy();
  const deadline = setTimeout(close, 20_000).unref();
  peer.once('close', () => clearTimeout(deadline));
  server.on('error', close);
  server.once('connection', client => {
    client.on('error', close);
    let failures = 0;
    client.on('authentication', auth => {
      // Unsigned probes receive PK_OK only. ssh2 requires a subsequent
      // signed request before it can emit ready.
      if (auth.username === username && auth.method === 'publickey' &&
          auth.key.algo === key.type && auth.key.data.equals(key.getPublicSSH()) &&
          (auth.signature === undefined || (auth.blob && key.verify(auth.blob, auth.signature) === true))) {
        auth.accept();
        return;
      }
      auth.reject(['publickey']);
      if (auth.method !== 'none' && ++failures >= 2) close();
    });
    client.once('ready', () => {
      deadline.refresh();
      client.once('session', acceptSession => {
        const session = acceptSession();
        session.once('exec', (accept, reject, { command }) => {
          if (!command || command.includes('\0')) return reject();
          // OpenSSH can send stdin and EOF in the same batch as exec. Accept
          // synchronously so ssh2 buffers them within its receive window while
          // we recheck ownership. Only the authorized child may consume input.
          const stream = accept();
          if (!stream || stream.destroyed) return close();
          stream.on('error', close);
          deadline.refresh();
          void assertCurrent().then(() => {
            clearTimeout(deadline);
            if (peer.destroyed || stream.destroyed || !stream.writable) return close();
            const child = spawn(helper, ['ssh-command', command], { windowsHide: true, stdio: 'pipe' });
            track(child);
            const stop = () => { if (child.exitCode === null && !child.killed) child.kill(); };
            peer.once('close', stop);
            stream.once('close', stop);
            child.on('error', close);
            child.stdin.on('error', error => {
              if ((error as NodeJS.ErrnoException).code !== 'EPIPE') close();
            });
            stream.pipe(child.stdin);
            child.stdout.pipe(stream, { end: false });
            child.stderr.pipe(stream.stderr, { end: false });
            child.once('close', code => {
              peer.off('close', stop);
              if (peer.destroyed || stream.destroyed) return;
              stream.exit(code ?? 1);
              stream.end();
            });
          }).catch(close);
        });
      });
    });
  });
  server.injectSocket(peer);
}
