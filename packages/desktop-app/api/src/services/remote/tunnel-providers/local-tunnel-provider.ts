import type { ChildProcess } from 'child_process';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

export interface LocalTunnelProviderOptions {
  /**
   * Hostname to use for the local tunnel URLs.
   * Defaults to 'localhost'.
   */
  hostname?: string;
  logger?: {
    log?: LogFn;
    warn?: LogFn;
    error?: LogFn;
    debug?: LogFn;
  };
}

/**
 * Internal registry mapping ports to agentIds.
 * This allows the subdomain resolver middleware to look up the agent
 * without exposing agentId in headers (which would be an injection risk).
 */
const portToAgentRegistry = new Map<number, string>();

// Debug: unique ID for this module instance
const moduleInstanceId = Math.random().toString(36).substring(7);
console.log(`🔧 [LocalTunnel] Module loaded, instance ID: ${moduleInstanceId}`);

/**
 * Look up agentId from a local tunnel port.
 * Used by subdomain resolver middleware for local dev routing.
 */
export function getAgentIdFromLocalPort(port: number): string | null {
  const allEntries = Array.from(portToAgentRegistry.entries());
  console.log(
    `🔍 [LocalTunnel] getAgentIdFromLocalPort(${port}) called in instance ${moduleInstanceId}`
  );
  console.log(
    `🔍 [LocalTunnel] Registry has ${allEntries.length} entries: ${JSON.stringify(allEntries)}`
  );
  const result = portToAgentRegistry.get(port) ?? null;
  console.log(`🔍 [LocalTunnel] Lookup result for port ${port}: ${result || 'NOT FOUND'}`);
  return result;
}

/**
 * Register an agentId for a local tunnel port.
 * Used internally by LocalTunnelProvider.
 */
export function registerLocalTunnelPort(port: number, agentId: string): void {
  console.log(
    `✅ [LocalTunnel] Registering port ${port} -> agent ${agentId} in instance ${moduleInstanceId}`
  );
  portToAgentRegistry.set(port, agentId);
  console.log(`✅ [LocalTunnel] Registry now has ${portToAgentRegistry.size} entries`);
}

/**
 * Unregister a local tunnel port when tunnel exits.
 */
export function unregisterLocalTunnelPort(port: number): void {
  console.log(`🗑️ [LocalTunnel] Unregistering port ${port} in instance ${moduleInstanceId}`);
  portToAgentRegistry.delete(port);
  console.log(`🗑️ [LocalTunnel] Registry now has ${portToAgentRegistry.size} entries`);
}

/**
 * A development-only tunnel provider that mimics the behavior of Cloudflared
 * without requiring any external binary or actual tunnel infrastructure.
 *
 * Each agent gets its own random port, similar to how Cloudflare gives each
 * agent its own subdomain. The port-to-agent mapping is maintained internally
 * so the middleware can resolve the agent without headers.
 *
 * The generated URLs follow the pattern: http://localhost:<random-port>
 */
export class LocalTunnelProvider implements TunnelProvider {
  public readonly id: TunnelProviderId = 'local';
  public readonly displayName = 'Local (Dev)';
  public readonly urlPatterns = [
    // Match localhost URLs with port - capture the FULL URL including protocol
    /(https?:\/\/localhost:\d+)/i,
    // Match 127.0.0.1 URLs with port
    /(https?:\/\/127\.0\.0\.1:\d+)/i,
    // Match custom hostname pattern (for dev domains like *.local)
    /(https?:\/\/[a-z0-9.-]+:\d+)/i,
  ];

  private readonly hostname: string;
  private readonly logger: LocalTunnelProviderOptions['logger'];

  constructor(options: LocalTunnelProviderOptions = {}) {
    this.hostname = options.hostname || 'localhost';
    this.logger = options.logger;
  }

  public isSupported(): boolean {
    return true;
  }

  public async ensureDependencies(): Promise<boolean> {
    this.logger?.debug?.('Local tunnel provider has no dependencies');
    return true;
  }

  public spawnTunnel(options: TunnelSpawnOptions): ChildProcess {
    if (!options.agentId) {
      throw new Error(
        'LocalTunnelProvider requires agentId to be specified. ' +
          'Each tunnel must be associated with a specific agent for routing.'
      );
    }
    const agentId = options.agentId;
    const targetPort = parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);

    // Find a random available port and start a proxy
    const proxyPort = this.findAvailablePort();

    this.logger?.log?.(
      `🏠 [LocalTunnel] Starting local tunnel proxy on port ${proxyPort} -> ${targetPort} (agent ${agentId})`
    );

    // Register the port-to-agent mapping internally (using exported function for consistency)
    registerLocalTunnelPort(proxyPort, agentId);

    // Write script to temp file (command line too long for -e)
    const scriptContent = this.buildProxyScript(proxyPort, targetPort, agentId);
    const scriptPath = path.join(os.tmpdir(), `aglit-tunnel-${agentId}-${proxyPort}.js`);
    fs.writeFileSync(scriptPath, scriptContent);

    let nodeExecutable: string;
    try {
      nodeExecutable = PathManager.getNodeExecutablePath();
    } catch (error) {
      this.logger?.error?.(
        `[LocalTunnel] Failed to resolve Node runtime: ${error instanceof Error ? error.message : error}`
      );
      throw new Error(
        `LocalTunnel requires a Node.js runtime but none was found: ${error instanceof Error ? error.message : error}`
      );
    }

    const child = spawn(nodeExecutable, [scriptPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const label = `local:${agentId}`;

    child.on('exit', (code, signal) => {
      // Clean up the registry and temp file when the tunnel exits
      unregisterLocalTunnelPort(proxyPort);
      try {
        fs.unlinkSync(scriptPath);
      } catch {
        // Ignore cleanup errors
      }
      this.logger?.warn?.(
        `[LocalTunnel] Process exited (code=${code}, signal=${signal}) for ${label}`
      );
    });

    return child;
  }

  public normalizeUrl(rawUrl: string): string {
    return rawUrl.replace(/\/$/, '');
  }

  public buildTunnelUrl(_domain: string): string {
    // For local tunnels, this is called before we know the port
    // The actual URL comes from spawnTunnel's stdout
    // Return a placeholder that will be replaced
    const port = process.env.REMOTE_ACCESS_SERVER_PORT || '49118';
    return `http://${this.hostname}:${port}`;
  }

  public buildPublicChatUrl(tunnelUrl: string, _agentId: string, _domain?: string): string {
    // Local tunnel uses the same /chats route as cloudflare
    // The port identifies the agent, not the path
    const baseUrl = tunnelUrl.replace(/\/$/, '');
    return `${baseUrl}/chats`;
  }

  /**
   * Resolve agent ID from a localhost URL or hostname.
   * Extracts the port and looks it up in the internal registry.
   */
  public async resolveAgentFromTunnel(hostOrUrl: string): Promise<string | null> {
    // Extract port from URL or hostname
    // Supports: localhost:49201, http://localhost:49201, 127.0.0.1:49201
    const portMatch = hostOrUrl.match(/:(\d+)/);
    if (!portMatch) {
      return null;
    }

    const port = parseInt(portMatch[1], 10);
    if (isNaN(port)) {
      return null;
    }

    const agentId = getAgentIdFromLocalPort(port);
    if (agentId) {
      this.logger?.debug?.(`[LocalTunnel] Resolved port ${port} to agent ${agentId}`);
    }
    return agentId;
  }

  private findAvailablePort(): number {
    // Start from a base port and find an available one
    const basePort = 49200;
    for (let offset = 0; offset < 100; offset++) {
      const port = basePort + offset;
      if (!portToAgentRegistry.has(port) && this.isPortAvailable(port)) {
        return port;
      }
    }
    // Fallback to a random port in a higher range
    return 49200 + Math.floor(Math.random() * 800);
  }

  private isPortAvailable(port: number): boolean {
    try {
      const server = net.createServer();
      server.listen(port);
      server.close();
      return true;
    } catch {
      return false;
    }
  }

  private buildProxyScript(proxyPort: number, targetPort: number, agentId: string): string {
    // Read OAuth token to register with local worker
    const homeDir = os.homedir();
    const devOauthPath = path.join(homeDir, '.aglit-ai-dev', 'oauth.json');
    const prodOauthPath = path.join(homeDir, '.aglit-ai', 'oauth.json');
    let accessToken = '';

    for (const oauthPath of [devOauthPath, prodOauthPath]) {
      try {
        if (fs.existsSync(oauthPath)) {
          const oauthData = JSON.parse(fs.readFileSync(oauthPath, 'utf-8'));
          const sessions = oauthData?.sessions?.userSessions || {};
          const firstSession = Object.values(sessions)[0] as any;
          if (firstSession?.tokens?.accessToken) {
            accessToken = firstSession.tokens.accessToken;
            break;
          }
        }
      } catch {
        // Ignore
      }
    }

    return `
const http = require('http');
const proxyPort = ${proxyPort};
const targetPort = ${targetPort};
const agentId = ${JSON.stringify(agentId)};
const accessToken = ${JSON.stringify(accessToken)};
const tunnelUrl = 'http://localhost:' + proxyPort;
const publicChatUrl = tunnelUrl + '/chats';
const userChatUrl = 'http://localhost:8787/agents/' + agentId + '/chats';

// Register tunnel with local worker for Anywhere Access (user chat)
function registerWithWorker() {
  if (!accessToken) {
    console.error('[LocalTunnel] No OAuth token - user chat via worker will not work');
    return;
  }
  const body = JSON.stringify({ tunnelUrl: tunnelUrl, enabled: true });
  const req = http.request({
    hostname: 'localhost',
    port: 8787,
    path: '/api/users/me/remote-access',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Authorization': 'Bearer ' + accessToken,
    },
  }, (res) => {
    let data = '';
    res.on('data', (chunk) => { data += chunk; });
    res.on('end', () => {
      if (res.statusCode === 200) {
        console.error('[LocalTunnel] Registered with local worker (port 8787)');
      } else {
        console.error('[LocalTunnel] Worker registration failed:', res.statusCode, data.substring(0, 200));
      }
    });
  });
  req.on('error', (err) => {
    console.error('[LocalTunnel] Worker not running at localhost:8787 - user chat will not work');
    console.error('[LocalTunnel] Start worker with: cd packages/public-api && pnpm run dev');
  });
  req.write(body);
  req.end();
}

const server = http.createServer((req, res) => {
  const options = {
    hostname: 'localhost',
    port: targetPort,
    path: req.url,
    method: req.method,
    headers: {
      ...req.headers,
      host: 'localhost:' + targetPort,
      'x-forwarded-host': req.headers.host || ('localhost:' + proxyPort),
      'x-local-tunnel-port': proxyPort.toString(),
    },
  };

  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    console.error('[LocalTunnel] Proxy error:', err.message);
    res.writeHead(502);
    res.end('Bad Gateway: ' + err.message);
  });

  req.pipe(proxyReq);
});

server.listen(proxyPort, () => {
  registerWithWorker();
  setTimeout(() => {
    console.log('Your quick Tunnel has been created! Visit it at (for development):');
    console.log(publicChatUrl);
    console.error('[LocalTunnel] Public chat (direct): ' + publicChatUrl);
    console.error('[LocalTunnel] User chat (via worker): ' + userChatUrl);
    console.error('[LocalTunnel] Proxy ' + proxyPort + ' -> ' + targetPort + ' for agent: ' + agentId);
  }, 100);
});

process.on('SIGTERM', () => {
  console.error('[LocalTunnel] SIGTERM');
  server.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.error('[LocalTunnel] SIGINT');
  server.close();
  process.exit(0);
});
`;
  }
}
