import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import {
  getStaticToolSmokeDefinitions,
  resolveToolSmokeDefinition,
  type ToolSmokeCase,
  type ToolSmokeDefinition,
} from './smoke-tool-registry.ts';

type CliArgs = {
  toolId?: string;
  caseName?: string;
  json?: string;
  setValues: string[];
  list: boolean;
  dryRun: boolean;
  noLaunch: boolean;
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const desktopAppDir = path.join(repoRoot, 'packages', 'desktop-app');
const localSdkSmokeServerPath = path.join(desktopAppDir, 'api', 'dev-server.ts');
const localSdkTsconfigPath = path.join(desktopAppDir, 'api', 'tsconfig.json');
const tsxBinaryPath =
  process.platform === 'win32'
    ? path.join(repoRoot, 'node_modules', '.bin', 'tsx.cmd')
    : path.join(repoRoot, 'node_modules', '.bin', 'tsx');
const desktopAppMainPath = path.join(
  desktopAppDir,
  'dist-electron',
  'desktop-app',
  'electron',
  'main.js'
);

const parseCliArgs = (argv: string[]): CliArgs => {
  const parsed: CliArgs = {
    setValues: [],
    list: false,
    dryRun: false,
    noLaunch: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case '--tool':
        parsed.toolId = argv[index + 1];
        index += 1;
        break;
      case '--case':
        parsed.caseName = argv[index + 1];
        index += 1;
        break;
      case '--json':
        parsed.json = argv[index + 1];
        index += 1;
        break;
      case '--set':
        parsed.setValues.push(argv[index + 1] ?? '');
        index += 1;
        break;
      case '--list':
        parsed.list = true;
        break;
      case '--dry-run':
        parsed.dryRun = true;
        break;
      case '--no-launch':
        parsed.noLaunch = true;
        break;
      default:
        throw new Error(`Unknown argument "${token}".`);
    }
  }

  return parsed;
};

const parseValue = (value: string): unknown => {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed === 'undefined') return undefined;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return JSON.parse(trimmed);
  }
  if (!trimmed.startsWith('0x') && trimmed !== '') {
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric)) {
      return numeric;
    }
  }
  return value;
};

const parseSetValues = (entries: string[]): Record<string, unknown> => {
  const result: Record<string, unknown> = {};
  for (const entry of entries) {
    const separatorIndex = entry.indexOf('=');
    if (separatorIndex <= 0) {
      throw new Error(`Invalid --set value "${entry}". Expected key=value.`);
    }
    const key = entry.slice(0, separatorIndex).trim();
    const value = entry.slice(separatorIndex + 1);
    result[key] = parseValue(value);
  }
  return result;
};

const resolveCase = (definition: ToolSmokeDefinition, caseName?: string): ToolSmokeCase | null => {
  if (!caseName) return null;
  const matched = definition.cases?.find(entry => entry.name === caseName);
  if (!matched) {
    throw new Error(`Case "${caseName}" is not defined for tool "${definition.id}".`);
  }
  return matched;
};

const buildInput = (definition: ToolSmokeDefinition, args: CliArgs): Record<string, unknown> => {
  const caseInput = resolveCase(definition, args.caseName)?.input ?? {};
  const jsonInput = args.json ? (JSON.parse(args.json) as Record<string, unknown>) : {};
  const setInput = parseSetValues(args.setValues);
  return {
    ...caseInput,
    ...jsonInput,
    ...setInput,
  };
};

const defaultUserDataPath = (): string => {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Aglit AI (Dev)');
  }
  return path.join(os.homedir(), '.config', 'Aglit AI (Dev)');
};

const resolveIpcConfigPath = (): string => {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim();
  if (override) return override;
  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() ||
    path.join(process.env.AGLIT_USER_DATA_PATH?.trim() || defaultUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
};

const canConnectToIpcEndpoint = async (endpoint: string): Promise<boolean> =>
  await new Promise(resolve => {
    const socket = net.createConnection(endpoint);
    const finish = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1_000);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });

const isLocalSdkReady = async (): Promise<boolean> => {
  try {
    const configPath = resolveIpcConfigPath();
    if (!fs.existsSync(configPath)) return false;
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { endpoint?: string; token?: string; transport?: string };
    if (!parsed.endpoint || !parsed.token) return false;
    if (parsed.transport === 'pipe' || parsed.endpoint.startsWith('\\\\.\\pipe\\')) {
      return await canConnectToIpcEndpoint(parsed.endpoint);
    }
    return fs.existsSync(parsed.endpoint);
  } catch {
    return false;
  }
};

const getLocalSdkLaunchCommand = (): { command: string; args: string[] } | null => {
  if (fs.existsSync(localSdkSmokeServerPath)) {
    return {
      command: fs.existsSync(tsxBinaryPath)
        ? tsxBinaryPath
        : process.platform === 'win32'
          ? 'pnpm.cmd'
          : 'pnpm',
      args: [
        ...(fs.existsSync(tsxBinaryPath)
          ? ['--tsconfig', localSdkTsconfigPath, localSdkSmokeServerPath]
          : [
              '--filter',
              '@aglit-ai/desktop-app',
              'exec',
              'tsx',
              '--tsconfig',
              'api/tsconfig.json',
              'api/dev-server.ts',
            ]),
      ],
    };
  }

  if (fs.existsSync(desktopAppMainPath)) {
    const electronBin =
      process.platform === 'win32'
        ? path.join(repoRoot, 'node_modules', '.bin', 'electron.cmd')
        : path.join(repoRoot, 'node_modules', '.bin', 'electron');
    if (fs.existsSync(electronBin)) {
      return {
        command: electronBin,
        args: [desktopAppMainPath],
      };
    }
  }

  return process.platform === 'win32'
    ? { command: 'pnpm.cmd', args: ['--filter', '@aglit-ai/desktop-app', 'start'] }
    : { command: 'pnpm', args: ['--filter', '@aglit-ai/desktop-app', 'start'] };
};

const quoteWindowsArg = (value: string): string => {
  if (value.length === 0) return '""';
  if (!/[ \t"]/u.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const ensureLocalSdk = async (
  definition: ToolSmokeDefinition,
  noLaunch: boolean
): Promise<void> => {
  if (!definition.requiresLocalSdk) return;
  if (await isLocalSdkReady()) return;
  if (noLaunch || !definition.launchDesktopAppIfNeeded) {
    throw new Error(
      `Tool "${definition.id}" requires local SDK IPC. Start the minimal SDK runtime or rerun without --no-launch.`
    );
  }

  const launch = getLocalSdkLaunchCommand();
  if (!launch) {
    throw new Error(
      'Unable to determine how to launch a local SDK runtime for browser smoke tests.'
    );
  }

  const launchEnv = {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV ?? 'development',
    AGLIT_ENV: process.env.AGLIT_ENV ?? 'development',
    AGLIT_API_HMR_DISABLE_WATCH: process.env.AGLIT_API_HMR_DISABLE_WATCH ?? '1',
    AGLIT_API_HMR_SKIP_WARMUP: process.env.AGLIT_API_HMR_SKIP_WARMUP ?? 'true',
    AGLIT_SDK_BYPASS_XPC: process.env.AGLIT_SDK_BYPASS_XPC ?? '1',
    AGLIT_SDK_ALLOW_SOCKET_FALLBACK: process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ?? '1',
  };

  const child =
    process.platform === 'win32'
      ? spawn(
          'cmd.exe',
          [
            '/d',
            '/s',
            '/c',
            `${quoteWindowsArg(launch.command)} ${launch.args.map(quoteWindowsArg).join(' ')}`,
          ],
          {
            cwd: repoRoot,
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: launchEnv,
          }
        )
      : spawn(launch.command, launch.args, {
          cwd: repoRoot,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: launchEnv,
        });
  child.unref();

  const timeoutAt = Date.now() + 45_000;
  while (Date.now() < timeoutAt) {
    if (await isLocalSdkReady()) return;
    await sleep(1_000);
  }

  throw new Error(
    `Timed out waiting for local SDK IPC after launching the local SDK runtime for "${definition.id}".`
  );
};

const buildProcessArgs = (
  definition: ToolSmokeDefinition,
  input: Record<string, unknown>
): { args: string[]; env: NodeJS.ProcessEnv } => {
  const baseArgs = ['--experimental-strip-types', definition.entrypoint];
  const env = { ...process.env };

  if (definition.requiresLocalSdk) {
    const userDataPath = defaultUserDataPath();
    const ipcDir = path.join(userDataPath, 'ipc');
    env.NODE_ENV = 'development';
    env.AGLIT_ENV = 'development';
    env.AGLIT_USER_DATA_PATH = userDataPath;
    env.AGLIT_SDK_IPC_DIR = ipcDir;
    env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(ipcDir, 'sdk-ipc.json');
    env.AGLIT_SDK_BYPASS_XPC = '1';
    env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = '1';
  }

  switch (definition.inputMode) {
    case 'json-argv':
      return {
        args: [...baseArgs, JSON.stringify(input)],
        env,
      };
    case 'env-json':
      if (!definition.inputEnvVar) {
        throw new Error(`Tool "${definition.id}" is missing inputEnvVar configuration.`);
      }
      env[definition.inputEnvVar] = JSON.stringify(input);
      return { args: baseArgs, env };
    case 'cli-flags': {
      const cliArgs: string[] = [];
      for (const [key, rawValue] of Object.entries(input)) {
        if (rawValue === undefined) continue;
        if (typeof rawValue === 'boolean') {
          if (rawValue) cliArgs.push(`--${key}`);
          continue;
        }
        cliArgs.push(
          `--${key}`,
          typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue)
        );
      }
      return {
        args: [...baseArgs, ...cliArgs],
        env,
      };
    }
    default:
      throw new Error(`Unsupported input mode for "${definition.id}".`);
  }
};

const runToolProcess = async (
  definition: ToolSmokeDefinition,
  input: Record<string, unknown>
): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
  const { args, env } = buildProcessArgs(definition, input);
  const workerPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'smoke-tool-worker.ts'
  );

  return await new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(workerPath, {
      workerData: {
        entrypoint: definition.entrypoint,
        argv: args.slice(2),
        env,
      },
      execArgv: ['--experimental-strip-types'],
    });

    const timeout = setTimeout(() => {
      settled = true;
      void worker.terminate();
      reject(new Error(`Timed out waiting for tool "${definition.id}" to finish.`));
    }, 60_000);

    worker.once('message', result => {
      clearTimeout(timeout);
      settled = true;
      void worker.terminate();
      resolve(result as { exitCode: number; stdout: string; stderr: string });
    });
    worker.once('error', error => {
      clearTimeout(timeout);
      settled = true;
      reject(error);
    });
    worker.once('exit', code => {
      clearTimeout(timeout);
      if (settled) {
        return;
      }
      if (code !== 0) {
        reject(new Error(`Tool worker exited unexpectedly with code ${code}.`));
      }
    });
  });
};

const printList = (): void => {
  const definitions = getStaticToolSmokeDefinitions();
  process.stdout.write('Registered smoke tools:\n');
  for (const definition of definitions) {
    process.stdout.write(`- ${definition.id} (${definition.backend})\n`);
    for (const testCase of definition.cases ?? []) {
      process.stdout.write(`  case: ${testCase.name}\n`);
    }
  }
};

const main = async () => {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.list) {
    printList();
    return;
  }
  if (!args.toolId) {
    throw new Error('Missing required --tool <toolId>.');
  }

  const definition = resolveToolSmokeDefinition(args.toolId);
  if (!definition) {
    throw new Error(`Unknown tool "${args.toolId}".`);
  }

  const input = buildInput(definition, args);
  if (Object.keys(input).length === 0) {
    throw new Error(
      `No input provided for "${definition.id}". Use --case, --json, or one or more --set key=value flags.`
    );
  }

  if (args.dryRun) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: definition.id,
          backend: definition.backend,
          entrypoint: path.relative(repoRoot, definition.entrypoint),
          requiresLocalSdk: definition.requiresLocalSdk ?? false,
          requiresElevation: definition.requiresElevation ?? false,
          input,
        },
        null,
        2
      )}\n`
    );
    return;
  }

  await ensureLocalSdk(definition, args.noLaunch);
  const result = await runToolProcess(definition, input);
  process.stdout.write(result.stdout);
  if (result.stderr.trim()) {
    process.stderr.write(result.stderr);
  }
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
  }
};

void main().catch(error => {
  const message = error instanceof Error ? error.message : String(error || 'unknown_error');
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
