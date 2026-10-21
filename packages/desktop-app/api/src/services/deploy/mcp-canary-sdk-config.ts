import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readLocalSdkAuthorizationToken } from '../sdk/local-sdk-authorization';

/** A canary must never inherit the active generation's endpoint or HTTP fallbacks. */
export function createMcpCanarySdkConfig(sourcePath: string, port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid MCP canary port');
  const token = readLocalSdkAuthorizationToken(sourcePath);
  if (!token) {
    throw new Error('MCP canary requires the existing localhost SDK credential');
  }
  const directory = fs.mkdtempSync(path.join(path.dirname(sourcePath), 'mcp-canary-'));
  fs.chmodSync(directory, 0o700);
  const configPath = path.join(directory, 'sdk-ipc.json');
  const cleanup = () => fs.rmSync(directory, { recursive: true, force: true });
  try {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        token,
        httpBaseUrl: `http://127.0.0.1:${port}`,
        httpFallbackDisabled: true,
      }),
      { mode: 0o600, flag: 'wx' }
    );
    return { configPath, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function assertMcpCanaryGeneration(health: unknown, expectedId: string): void {
  const payload = health as { generationId?: unknown; activeGenerationId?: unknown } | null;
  const actual = payload?.activeGenerationId ?? payload?.generationId;
  if (actual !== expectedId)
    throw new Error(`MCP canary endpoint does not serve generation ${expectedId}`);
}

/** Query the SDK embedded in the exact candidate MCP, without creating a session. */
export function assertMcpCanarySdkSupport(
  nodePath: string,
  mcpServerPath: string,
  nodeSearchPath?: string
): void {
  const result = spawnSync(nodePath, [mcpServerPath, '--sdk-capabilities', '--deploy-canary'], {
    timeout: 15000,
    killSignal: 'SIGKILL',
    windowsHide: true,
    stdio: 'pipe',
    env: { ...process.env, ...(nodeSearchPath ? { NODE_PATH: nodeSearchPath } : {}) },
  });
  if (result.status !== 0 || result.error) {
    throw new Error(
      `Candidate packaged SDK could not load: ${String(result.stderr).trim().slice(0, 1000)}`
    );
  }
  let capabilities: { httpPinnedConfigVersion?: unknown };
  try {
    capabilities = JSON.parse(String(result.stdout));
  } catch {
    throw new Error('Candidate packaged SDK did not report its pinned HTTP capability');
  }
  if (capabilities?.httpPinnedConfigVersion !== 1) {
    throw new Error(
      'Candidate packaged SDK does not support pinned HTTP config; rebuild its SDK artifact'
    );
  }
}

export async function stopMcpCanaryChild(child: ChildProcess): Promise<void> {
  child.stdin?.destroy();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const waitForExit = (timeoutMs: number) =>
    new Promise<boolean>(resolve => {
      const finish = (exited: boolean) => {
        clearTimeout(timer);
        child.off('exit', exitedListener);
        resolve(exited);
      };
      const exitedListener = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      child.once('exit', exitedListener);
      if (child.exitCode !== null || child.signalCode !== null) finish(true);
    });
  child.kill('SIGTERM');
  if (await waitForExit(2000)) return;
  child.kill('SIGKILL');
  if (!(await waitForExit(2000))) throw new Error('Candidate MCP did not exit after SIGKILL');
}
