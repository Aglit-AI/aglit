import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';

/** Exercise Electron's archive-aware resolver and the OS spawn boundary without inference. */
export function checkCodexNativeLaunch(appPath: string): void {
  if (!process.versions.electron) throw new Error('Codex preflight requires packaged Electron');
  const resources = process.platform === 'darwin'
    ? path.join(appPath, 'Contents', 'Resources')
    : path.join(appPath.toLowerCase().endsWith('.exe') ? path.dirname(appPath) : appPath, 'resources');
  const archived = fs.existsSync(path.join(resources, 'app.asar'));
  const appRoot = path.join(resources, archived ? 'app.asar' : 'app');
  const runtimeRoot = path.join(resources, archived ? 'app.asar.unpacked' : 'app');
  const node = path.join(runtimeRoot, 'dist-electron', 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  const launcher = path.join(appRoot, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const expected = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).dependencies?.['@openai/codex'];
  if (typeof expected !== 'string' || !/^\d+\.\d+\.\d+$/.test(expected)) {
    throw new Error('Packaged Codex dependency must have an exact version pin.');
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-preflight-'));
  try {
    // Never read operator credentials, attach a thread, or spend model quota.
    const command = resolveCodexNativeCommand(node, [launcher, '--version'], {
      ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home,
    });
    const child = spawnSync(command.command, command.args, {
      cwd: home, env: command.env, encoding: 'utf8', timeout: 10_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (child.error || child.status !== 0 || child.stdout?.trim() !== `codex-cli ${expected}`) {
      throw new Error(`Packaged Codex native launch failed: ${child.error?.message || child.stderr || child.status || 'invalid version output'}`);
    }
    console.log(`Packaged Codex native launch passed: ${child.stdout.trim()}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    if (!process.argv[2]) throw new Error('Candidate app path is required');
    checkCodexNativeLaunch(process.argv[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
