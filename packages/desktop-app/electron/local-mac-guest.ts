import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

export type LocalMacGuestStatus = {
  mode: 'local' | 'remote';
  state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error';
  vmId?: string;
  error?: string;
};

export type LocalMacGuestOptions = {
  vmId: string;
  sshUser: string;
  sshIdentityFile: string;
  sshKnownHostsFile: string;
  guestApiPort?: number;
};

const validName = (value: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);

export const validateLocalMacGuestOptions = (value: unknown): LocalMacGuestOptions => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Guest connection settings are required');
  }
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      key =>
        !['vmId', 'sshUser', 'sshIdentityFile', 'sshKnownHostsFile', 'guestApiPort'].includes(key)
    )
  ) {
    throw new Error('Unknown guest connection setting');
  }
  if (
    typeof input.vmId !== 'string' ||
    !validName(input.vmId) ||
    typeof input.sshUser !== 'string' ||
    !validName(input.sshUser)
  ) {
    throw new Error('Invalid VM name or SSH user');
  }
  if (
    typeof input.sshIdentityFile !== 'string' ||
    !path.isAbsolute(input.sshIdentityFile) ||
    typeof input.sshKnownHostsFile !== 'string' ||
    !path.isAbsolute(input.sshKnownHostsFile)
  ) {
    throw new Error('Guest SSH identity and known-hosts paths must be absolute');
  }
  const guestApiPort = input.guestApiPort ?? 49117;
  if (
    !Number.isInteger(guestApiPort) ||
    (guestApiPort as number) < 1 ||
    (guestApiPort as number) > 65535
  ) {
    throw new Error('Invalid guest API port');
  }
  return {
    vmId: input.vmId,
    sshUser: input.sshUser,
    sshIdentityFile: input.sshIdentityFile,
    sshKnownHostsFile: input.sshKnownHostsFile,
    guestApiPort: guestApiPort as number,
  };
};

const runTart = (args: string[]): string => {
  const result = spawnSync('tart', args, { encoding: 'utf8', timeout: 15000 });
  if (result.error || result.status !== 0) {
    throw new Error(
      `Tart ${args[0]} failed: ${result.error?.message || result.stderr?.trim() || 'unknown error'}`
    );
  }
  return result.stdout.trim();
};

export const isTartVmRunning = (metadata: unknown): boolean => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('Invalid Tart VM status');
  }
  const running = (metadata as Record<string, unknown>).Running;
  if (typeof running !== 'boolean') throw new Error('Invalid Tart VM status');
  return running;
};

export const isLocalMacGuestHostRendererUrl = (
  rendererUrl: string,
  apiPort: number,
  devPort?: number
): boolean => {
  try {
    const parsed = new URL(rendererUrl);
    return (
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase()) &&
      (Number(parsed.port) === apiPort ||
        (devPort !== undefined && Number(parsed.port) === devPort))
    );
  } catch {
    return false;
  }
};

export const canControlLocalMacGuest = (input: {
  senderIsMainWindow: boolean;
  frameIsMainFrame: boolean;
  frameUrl: string;
  currentUrl: string;
  apiPort: number;
  devPort?: number;
}): boolean =>
  input.senderIsMainWindow &&
  input.frameIsMainFrame &&
  input.frameUrl === input.currentUrl &&
  isLocalMacGuestHostRendererUrl(input.frameUrl, input.apiPort, input.devPort) &&
  isLocalMacGuestHostRendererUrl(input.currentUrl, input.apiPort, input.devPort);

export const GUEST_PUBLISHING_PREFLIGHT_COMMAND =
  'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem" && printf \'AGLIT_LOCAL_GUEST=%s\\nAGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=%s\\nAGLIT_REMOTE_ACCESS_DEVICE_ID=%s\\nAGLIT_MANAGED_DEVICE_ID=%s\\nAGLIT_MANAGED_DEVICE=%s\\nAGLIT_MANAGED_RUNTIME=%s\\n\' "${AGLIT_LOCAL_GUEST-}" "${AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED-}" "${AGLIT_REMOTE_ACCESS_DEVICE_ID-}" "${AGLIT_MANAGED_DEVICE_ID-}" "${AGLIT_MANAGED_DEVICE-}" "${AGLIT_MANAGED_RUNTIME-}"';

const isDisabledGuestEnv = (value: string | undefined): boolean => {
  const normalized = (value || '').trim().toLowerCase();
  return ['', '0', 'false', 'no', 'off'].includes(normalized);
};

export const parseGuestRuntimeEnv = (stdout: string): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    env[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return env;
};

export const assertGuestPublishingPreflight = (env: Record<string, string>): void => {
  if (env.AGLIT_LOCAL_GUEST !== '1') {
    throw new Error('Guest is not an isolated, remote-disabled local guest');
  }
  if (!isDisabledGuestEnv(env.AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED)) {
    throw new Error('Guest remote publishing is enabled');
  }
  if (
    (env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim() !== '' ||
    (env.AGLIT_MANAGED_DEVICE_ID || '').trim() !== ''
  ) {
    throw new Error('Guest has a remote access device identity');
  }
  if (
    !isDisabledGuestEnv(env.AGLIT_MANAGED_DEVICE) ||
    !isDisabledGuestEnv(env.AGLIT_MANAGED_RUNTIME)
  ) {
    throw new Error('Guest inherited managed device identity');
  }
};

const assertGuestActivationReady = (): void => {
  throw new Error(
    'Local guest activation is unavailable until preboot provisioning, live publisher attestation, and host enrollment are verified'
  );
};

export class LocalMacGuestController {
  private status: LocalMacGuestStatus = { mode: 'local', state: 'stopped' };
  private tunnel: ChildProcess | null = null;
  private guestProcess: ChildProcess | null = null;
  private proxy: http.Server | null = null;
  private readonly connections = new Set<net.Socket>();
  private socketDirectory: string | null = null;
  private token: Buffer | null = null;
  private pending: Promise<{ status: LocalMacGuestStatus; url: string; token: string }> | null =
    null;

  constructor(private readonly onStatus: (status: LocalMacGuestStatus) => void = () => {}) {}

  getStatus(): LocalMacGuestStatus {
    return { ...this.status };
  }

  private setStatus(status: LocalMacGuestStatus): void {
    this.status = status;
    this.onStatus(this.getStatus());
  }

  async start(
    input: unknown
  ): Promise<{ status: LocalMacGuestStatus; url: string; token: string }> {
    if (
      process.platform !== 'darwin' ||
      process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_MANAGED_RUNTIME === '1'
    ) {
      throw new Error('Local guest control is available only on unmanaged macOS hosts');
    }
    if (this.pending || !['stopped', 'error'].includes(this.status.state)) {
      throw new Error('Guest is already starting or running');
    }
    const options = validateLocalMacGuestOptions(input);
    assertGuestActivationReady();
    this.pending = this.startGuest(options);
    try {
      return await this.pending;
    } catch (error) {
      await this.cleanup();
      if (this.guestProcess) {
        try {
          runTart(['stop', options.vmId]);
        } catch {}
        this.guestProcess = null;
      }
      this.setStatus({
        mode: 'local',
        state: 'error',
        vmId: options.vmId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.pending = null;
    }
  }

  private async startGuest(
    options: LocalMacGuestOptions
  ): Promise<{ status: LocalMacGuestStatus; url: string; token: string }> {
    this.setStatus({ mode: 'local', state: 'starting', vmId: options.vmId });
    for (const file of [options.sshIdentityFile, options.sshKnownHostsFile]) {
      if (!fs.statSync(file).isFile()) throw new Error('Guest SSH credential path is not a file');
    }
    const metadata = JSON.parse(runTart(['get', options.vmId, '--format', 'json'])) as Record<
      string,
      unknown
    >;
    if (!isTartVmRunning(metadata)) {
      this.guestProcess = spawn('tart', ['run', options.vmId, '--no-graphics'], {
        stdio: 'ignore',
      });
      this.guestProcess.on('error', () =>
        this.setStatus({
          mode: 'local',
          state: 'error',
          vmId: options.vmId,
          error: 'Tart guest exited',
        })
      );
    }
    let guestIp = '';
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        guestIp = runTart(['ip', options.vmId]);
        if (net.isIP(guestIp) && (guestIp.startsWith('192.168.') || guestIp.startsWith('10.')))
          break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!net.isIP(guestIp) || !(guestIp.startsWith('192.168.') || guestIp.startsWith('10.'))) {
      throw new Error('Tart guest did not obtain a private vmnet address');
    }
    const sshOptions = [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=8',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      `UserKnownHostsFile=${options.sshKnownHostsFile}`,
      '-o',
      `IdentityFile=${options.sshIdentityFile}`,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `HostKeyAlias=aglit-guest-${options.vmId}`,
    ];
    const identityCheck = spawnSync(
      'ssh',
      [...sshOptions, `${options.sshUser}@${guestIp}`, GUEST_PUBLISHING_PREFLIGHT_COMMAND],
      { timeout: 12000, encoding: 'utf8' }
    );
    if (identityCheck.status !== 0) {
      throw new Error(
        'Guest SSH trust failed or guest contains a pre-seeded managed device identity'
      );
    }
    assertGuestPublishingPreflight(parseGuestRuntimeEnv(identityCheck.stdout || ''));
    this.socketDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-guest-'));
    fs.chmodSync(this.socketDirectory, 0o700);
    const socketPath = path.join(this.socketDirectory, 'api.sock');
    let tunnelError: Error | null = null;
    this.tunnel = spawn(
      'ssh',
      [
        '-N',
        ...sshOptions,
        '-o',
        'ExitOnForwardFailure=yes',
        '-L',
        `${socketPath}:127.0.0.1:${options.guestApiPort}`,
        `${options.sshUser}@${guestIp}`,
      ],
      { stdio: 'ignore' }
    );
    this.tunnel.on('error', error => {
      tunnelError = error;
    });
    this.tunnel.on('exit', () => {
      if (this.status.state === 'ready')
        this.setStatus({
          mode: 'local',
          state: 'recovering',
          vmId: options.vmId,
          error: 'Guest connection lost',
        });
    });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (tunnelError) throw tunnelError;
      if (this.tunnel.exitCode !== null)
        throw new Error('Authenticated guest SSH connection failed');
      if (fs.existsSync(socketPath)) {
        try {
          await new Promise<void>((resolve, reject) => {
            const request = http.get({ socketPath, path: '/health', timeout: 2000 }, response => {
              const chunks: Buffer[] = [];
              response.on('data', chunk => chunks.push(Buffer.from(chunk)));
              response.on('end', () => {
                let health: { localGuestSafe?: boolean } = {};
                try {
                  health = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                } catch {}
                response.statusCode === 200 && health.localGuestSafe === true
                  ? resolve()
                  : reject(new Error('Guest is not an isolated, remote-disabled local guest'));
              });
            });
            request.on('error', reject);
            request.on('timeout', () => request.destroy(new Error('Guest health timed out')));
          });
          break;
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === 'Guest is not an isolated, remote-disabled local guest'
          ) {
            throw error;
          }
        }
      }
      if (attempt === 29) throw new Error('Guest API did not become healthy');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    this.token = randomBytes(32);
    const token = this.token.toString('hex');
    const authorized = (request: http.IncomingMessage): boolean => {
      const supplied = request.headers['x-aglit-local-guest-token'];
      const candidate =
        typeof supplied === 'string' && /^[0-9a-f]{64}$/.test(supplied)
          ? Buffer.from(supplied, 'hex')
          : Buffer.alloc(32);
      return Boolean(this.token && timingSafeEqual(candidate, this.token));
    };
    this.proxy = http.createServer((request, response) => {
      if (!authorized(request)) {
        response.writeHead(401).end();
        return;
      }
      const headers = { ...request.headers };
      delete headers['x-aglit-local-guest-token'];
      const upstream = http.request(
        { socketPath, path: request.url, method: request.method, headers },
        guestResponse => {
          response.writeHead(guestResponse.statusCode || 502, guestResponse.headers);
          guestResponse.pipe(response);
        }
      );
      upstream.on('error', () => response.writeHead(502).end());
      request.pipe(upstream);
    });
    this.proxy.on('connection', socket => {
      this.connections.add(socket);
      socket.on('close', () => this.connections.delete(socket));
    });
    this.proxy.on('upgrade', (request, socket, head) => {
      if (!authorized(request)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      const headers = { ...request.headers };
      delete headers['x-aglit-local-guest-token'];
      const upstream = http.request({
        socketPath,
        path: request.url,
        method: request.method,
        headers,
      });
      upstream.on('upgrade', (response, guestSocket, guestHead) => {
        socket.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n`);
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined) socket.write(`${name}: ${value}\r\n`);
        }
        socket.write('\r\n');
        if (guestHead.length) socket.write(guestHead);
        if (head.length) guestSocket.write(head);
        socket.on('close', () => guestSocket.destroy());
        guestSocket.pipe(socket).pipe(guestSocket);
      });
      upstream.on('response', () =>
        socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      );
      upstream.on('error', () => socket.destroy());
      upstream.end();
    });
    const port = await new Promise<number>((resolve, reject) => {
      this.proxy!.once('error', reject);
      this.proxy!.listen(0, '127.0.0.1', () =>
        resolve((this.proxy!.address() as net.AddressInfo).port)
      );
    });
    this.setStatus({ mode: 'remote', state: 'ready', vmId: options.vmId });
    return { status: this.getStatus(), url: `http://127.0.0.1:${port}/`, token };
  }

  async stop(vmId?: string): Promise<LocalMacGuestStatus> {
    if (this.pending) throw new Error('Guest start is still in progress');
    const activeVmId = this.status.vmId;
    if (vmId !== undefined && vmId !== activeVmId)
      throw new Error('VM does not match the active guest');
    await this.cleanup();
    if (activeVmId && this.guestProcess) {
      try {
        runTart(['stop', activeVmId]);
      } catch {}
    }
    this.guestProcess = null;
    this.setStatus({ mode: 'local', state: 'stopped' });
    return this.getStatus();
  }

  private async cleanup(): Promise<void> {
    for (const connection of this.connections) connection.destroy();
    this.connections.clear();
    await new Promise<void>(resolve => {
      if (this.proxy) this.proxy.close(() => resolve());
      else resolve();
    });
    this.proxy = null;
    this.tunnel?.kill();
    this.tunnel = null;
    if (this.socketDirectory) fs.rmSync(this.socketDirectory, { recursive: true, force: true });
    this.socketDirectory = null;
    this.token = null;
  }
}
