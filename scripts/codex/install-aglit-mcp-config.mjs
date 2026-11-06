#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);
const defaultConfigPath = path.join(os.homedir(), '.codex', 'config.toml');
const defaultMcpPath = path.join(
  repoRoot,
  'packages',
  'desktop-app',
  'dist-electron',
  'desktop-app',
  'standalone',
  'mcp-stdio-server.js'
);

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) {
    continue;
  }
  const eq = arg.indexOf('=');
  if (eq >= 0) {
    args.set(arg.slice(2, eq), arg.slice(eq + 1));
  } else if (process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    args.set(arg.slice(2), process.argv[i + 1]);
    i += 1;
  } else {
    args.set(arg.slice(2), '1');
  }
}

const readOption = (name, fallback) => {
  const value =
    args.get(name) ?? process.env[`AGLIT_CODEX_MCP_${name.toUpperCase().replaceAll('-', '_')}`];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
};

const escapeToml = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

const assertNoDuplicateTomlTables = (content, source) => {
  const seen = new Set();
  const duplicates = new Set();
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*\[(?!\[)([^\]]+)\]\s*(?:#.*)?$/);
    if (!match) {
      continue;
    }
    const table = match[1].trim();
    if (seen.has(table)) {
      duplicates.add(table);
    }
    seen.add(table);
  }
  if (duplicates.size > 0) {
    throw new Error(
      `${source} contains duplicate TOML table(s): ${[...duplicates].join(', ')}. ` +
        'Refusing to overwrite a malformed Codex configuration.'
    );
  }
};

const resolveDefaultUserDataPath = () => {
  const explicit = process.env.AGLIT_USER_DATA_PATH;
  if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim();
  }

  if (process.platform === 'darwin') {
    const prodPath = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
    const devPath = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
    return fs.existsSync(prodPath) ? prodPath : devPath;
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const prodPath = path.join(appData, 'Aglit AI');
    const devPath = path.join(appData, 'Aglit AI (Dev)');
    return fs.existsSync(prodPath) ? prodPath : devPath;
  }

  const prodPath = path.join(os.homedir(), '.config', 'Aglit AI');
  const devPath = path.join(os.homedir(), '.config', 'Aglit AI (Dev)');
  return fs.existsSync(prodPath) ? prodPath : devPath;
};

const probeHealth = port =>
  new Promise(resolve => {
    const request = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/health',
        method: 'GET',
        timeout: 750,
      },
      response => {
        response.resume();
        resolve(response.statusCode === 200);
      }
    );
    request.on('error', () => resolve(false));
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.end();
  });

const resolveServerPort = async explicitPort => {
  if (explicitPort) {
    return explicitPort;
  }
  const candidates = [process.env.SERVER_PORT, process.env.PORT, '49117', '49217', '49218'].filter(
    (port, index, ports) => port && ports.indexOf(port) === index
  );
  for (const candidate of candidates) {
    if (await probeHealth(candidate)) {
      return candidate;
    }
  }
  return '49117';
};

const configPath = path.resolve(readOption('config', defaultConfigPath));
const mcpPath = path.resolve(readOption('mcp-path', defaultMcpPath));
const nodePath = path.resolve(readOption('node', process.execPath));
const serverName = readOption('server-name', 'aglit');
const employeeId = readOption('employee-id', 'root-agent');
const sessionId = readOption('session-id', 'codex-cli-aglit');
const serverPort = await resolveServerPort(args.get('server-port'));
const supervisorPort = readOption('supervisor-port', '49118');
const userDataPath = readOption('user-data-path', resolveDefaultUserDataPath());
const escapedServerName = serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

if (!fs.existsSync(mcpPath)) {
  throw new Error(
    `Aglit MCP server not found at ${mcpPath}. Run: pnpm --filter @aglit-ai/desktop-app run prepare:runtime`
  );
}

fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
const current = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
assertNoDuplicateTomlTables(current, configPath);
const serverPattern = new RegExp(
  `\\n?\\[mcp_servers\\."${escapedServerName}"\\][\\s\\S]*?(?=\\n\\[[^\\n]+\\]|\\s*$)`,
  'gm'
);
const envPattern = new RegExp(
  `\\n?\\[mcp_servers\\."${escapedServerName}"\\.env\\][\\s\\S]*?(?=\\n\\[[^\\n]+\\]|\\s*$)`,
  'gm'
);
const orphanedAglitMcpValuesPattern =
  /\n+command = "[^"]+"\nargs = \["[^"]*mcp-stdio-server\.js"[^\n]*\]\ntool_timeout_sec = \d+\n\nSERVER_PORT = "[^"]+"(?:\nAGLIT_RUNTIME_SUPERVISOR_PORT = "[^"]+")?\nAGLIT_SDK_BYPASS_XPC = "1"\nAGLIT_SDK_ALLOW_SOCKET_FALLBACK = "1"(?:\nAGLIT_SDK_ALLOW_HTTP_FALLBACK = "0")?(?:\nAGLIT_SDK_TRANSPORT = "(?:http|ipc)")?\nAGLIT_ENABLE_MCP_FILE_LOG = "1"\nAGLIT_SUPPRESS_STDIO_LOGS = "1"(?:\nAGLIT_USER_DATA_PATH = "[^"]+")?\n/gm;
const orphanedAglitMcpCommandPattern =
  /(^|\n)command = "[^"]+"\nargs = \["[^"]*mcp-stdio-server\.js"[^\n]*\]\ntool_timeout_sec = \d+(?:\.\d+)?(?=\n(?:\s*\n)*\[|\s*$)/gm;
const orphanedAglitMcpEnvLinePattern =
  /(^|\n)(?:SERVER_PORT|AGLIT_RUNTIME_SUPERVISOR_PORT|AGLIT_SDK_BYPASS_XPC|AGLIT_SDK_ALLOW_SOCKET_FALLBACK|AGLIT_SDK_ALLOW_HTTP_FALLBACK|AGLIT_SDK_TRANSPORT|AGLIT_ENABLE_MCP_FILE_LOG|AGLIT_SUPPRESS_STDIO_LOGS|AGLIT_USER_DATA_PATH) = "[^"]+"\n/gm;
const envLines = [
  'NODE_ENV = "production"',
  `SERVER_PORT = "${escapeToml(serverPort)}"`,
  `AGLIT_RUNTIME_SUPERVISOR_PORT = "${escapeToml(supervisorPort)}"`,
  'AGLIT_SDK_BYPASS_XPC = "1"',
  'AGLIT_SDK_ALLOW_SOCKET_FALLBACK = "1"',
  'AGLIT_SDK_TRANSPORT = "http"',
  'AGLIT_ENABLE_MCP_FILE_LOG = "1"',
  'AGLIT_SUPPRESS_STDIO_LOGS = "1"',
  ...(userDataPath ? [`AGLIT_USER_DATA_PATH = "${escapeToml(userDataPath)}"`] : []),
];
const block = `
[mcp_servers."${serverName}"]
command = "${escapeToml(nodePath)}"
args = ["${escapeToml(mcpPath)}", "--employee-id", "${escapeToml(employeeId)}", "--session-id", "${escapeToml(sessionId)}"]
tool_timeout_sec = 3153600000

[mcp_servers."${serverName}".env]
${envLines.join('\n')}
`;

const cleaned = current
  .replace(serverPattern, '')
  .replace(envPattern, '')
  .replace(orphanedAglitMcpValuesPattern, '\n')
  .replace(orphanedAglitMcpCommandPattern, '\n')
  .replace(orphanedAglitMcpEnvLinePattern, '\n')
  .trimEnd();
const next = `${cleaned}\n${block}`.trimStart();
assertNoDuplicateTomlTables(next, 'Generated Codex configuration');

const temporaryConfigPath = `${configPath}.tmp-${process.pid}`;
try {
  fs.writeFileSync(temporaryConfigPath, `${next.trimEnd()}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(temporaryConfigPath, configPath);
} finally {
  fs.rmSync(temporaryConfigPath, { force: true });
}
console.log(
  JSON.stringify(
    {
      configPath,
      serverName,
      mcpPath,
      nodePath,
      employeeId,
      sessionId,
      serverPort,
      supervisorPort,
      userDataPath: userDataPath || null,
    },
    null,
    2
  )
);
