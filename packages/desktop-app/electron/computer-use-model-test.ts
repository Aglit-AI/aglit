import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PathManager } from '../api/src/utils/path-manager';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';

/** Actual Codex CLI against the existing authorized Aglit broker. The test has
 * an empty ephemeral config home; no OAuth credentials are copied or imported. */
export async function testComputerUseModelHarness(deps: {
  model: string; profileRoot: string; assertOwner(): Promise<unknown>;
}) {
  await deps.assertOwner();
  const baseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL, token = process.env.AGLIT_PROXY_DUMMY_TOKEN;
  if (!baseUrl || !/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(baseUrl) || !token || !/^[a-f0-9]{64}$/.test(token)) throw Error('Aglit model broker unavailable');
  const directory = fs.mkdtempSync(path.join(deps.profileRoot, 'model-harness-test-'));
  fs.chmodSync(directory, 0o700);
  const output = path.join(directory, 'reply.txt');
  let checking = false;
  try {
    await new Promise<void>((resolve,reject) => {
      const cli = PathManager.getCodexCliPath();
      const js = /\.(c?js|mjs)$/.test(cli);
      const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
        '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false', '-c', 'features.browser_use=false',
        '-c', 'features.browser_use_external=false', '-c', 'features.in_app_browser=false', '-c', 'features.plugins=false',
        '-c', 'features.remote_plugin=false', '-c', 'web_search="disabled"',
        '--model', deps.model, '-c', 'model_provider="model_connection"', '-c', 'model_providers.model_connection.name="Model connection"',
        '-c', 'model_providers.model_connection.base_url=' + JSON.stringify(baseUrl), '-c', 'model_providers.model_connection.wire_api="responses"',
        '-c', 'model_providers.model_connection.env_key="AGLIT_MODEL_TEST_KEY"', '-c', 'model_providers.model_connection.requires_openai_auth=false',
        '--output-last-message', output, 'Reply exactly AGLIT_HARNESS_OK'];
      const command = resolveCodexNativeCommand(js ? PathManager.getNodeExecutablePath() : cli,
        js ? [cli, ...args] : args, { ...process.env, CODEX_HOME: directory, AGLIT_MODEL_TEST_KEY: token });
      const child = spawn(command.command, command.args, {
        cwd: directory, stdio: 'ignore', windowsHide: true, env: command.env,
      });
      const timeout = setTimeout(() => child.kill('SIGKILL'), 90000);
      const watchdog = setInterval(() => { if (!checking) { checking = true;
        void deps.assertOwner().catch(() => child.kill('SIGKILL')).finally(() => { checking = false; }); } }, 1000);
      child.once('error', () => { clearTimeout(timeout); clearInterval(watchdog); reject(Error('Codex harness test could not start')); });
      child.once('close', code => { clearTimeout(timeout); clearInterval(watchdog); code === 0 ? resolve() : reject(Error('Codex harness test did not complete')); });
    });
    await deps.assertOwner();
    const fd = fs.openSync(output, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 4096 || fs.readFileSync(fd,'utf8').trim() !== 'AGLIT_HARNESS_OK') throw Error('Codex harness reply did not match');
    } finally { fs.closeSync(fd); }
    return { model: deps.model, harness: 'codex', reply_verified: true, completed: true };
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
