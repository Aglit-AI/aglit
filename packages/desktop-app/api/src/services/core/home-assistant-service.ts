import { spawn, spawnSync, ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import path from 'path';

import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { SmartHomeCredentialStore } from './smart-home-credential-store';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8123;
const DEFAULT_BASE_URL = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;
const VENV_NAME = 'home-assistant';

type HomeAssistantStatus = 'stopped' | 'starting' | 'running' | 'error';

@singleton()
export class HomeAssistantService {
  private process: ChildProcessWithoutNullStreams | null = null;
  private status: HomeAssistantStatus = 'stopped';
  private startPromise: Promise<void> | null = null;

  async ensureRunning(baseUrl?: string): Promise<void> {
    if (!this.shouldManageLocalHomeAssistant(baseUrl)) {
      return;
    }
    if (await this.isHealthy(baseUrl)) {
      return;
    }
    await this.start(baseUrl);
  }

  async start(baseUrl?: string): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = (async () => {
      try {
        if (this.process) {
          return;
        }

        this.status = 'starting';
        await this.ensureConfig();
        await this.ensureInstalled();
        await this.maybeAutoProvisionAdmin();

        const { host } = this.resolveHostPort(baseUrl);
        const hassExecutable = this.getHassExecutable();
        const logPath = this.getLogPath();
        const configDir = this.getConfigDir();

        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        const logStream = fs.createWriteStream(logPath, { flags: 'a' });

        this.process = spawn(hassExecutable, ['-c', configDir], {
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            HASS_HTTP_HOST: host,
          },
        });

        this.process.stdout.on('data', chunk => logStream.write(chunk));
        this.process.stderr.on('data', chunk => logStream.write(chunk));

        this.process.on('exit', (code, signal) => {
          logStream.write(
            `\n[HomeAssistant] Exited with code=${code ?? 'null'} signal=${signal ?? 'null'}\n`
          );
          this.process = null;
          this.status = 'stopped';
        });

        await this.waitForHealthy(baseUrl);
        this.status = 'running';
      } catch (error) {
        this.status = 'error';
        this.process = null;
        throw error;
      } finally {
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  async stop(): Promise<void> {
    if (!this.process) {
      this.status = 'stopped';
      return;
    }
    this.process.kill('SIGTERM');
    this.process = null;
    this.status = 'stopped';
  }

  getStatus(): HomeAssistantStatus {
    return this.status;
  }

  private async ensureInstalled(): Promise<void> {
    const venvPython = this.getVenvPython();
    if (!fs.existsSync(venvPython)) {
      const systemPython = this.findPreferredPython();
      if (!systemPython) {
        throw new Error('Python 3.11 or 3.12 not found. Install Python to run Home Assistant.');
      }
      fs.mkdirSync(this.getVenvDir(), { recursive: true });
      const result = spawnSync(systemPython, ['-m', 'venv', this.getVenvDir()], {
        stdio: 'inherit',
      });
      if (result.status !== 0) {
        throw new Error('Failed to create Home Assistant virtual environment.');
      }
    }

    const importResult = spawnSync(venvPython, ['-c', 'import homeassistant'], {
      stdio: 'ignore',
    });
    if (importResult.status === 0) {
      const josepyCheck = spawnSync(
        venvPython,
        ['-c', 'import josepy; import sys; sys.exit(0 if hasattr(josepy, "ComparableX509") else 1)'],
        { stdio: 'ignore' }
      );
      if (josepyCheck.status === 0) {
        return;
      }
    }

    const pipInstallArgs = [...this.resolveHomeAssistantInstallArgs(), 'josepy<2.0.0'];
    const upgradePip = spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], {
      stdio: 'inherit',
    });
    if (upgradePip.status !== 0) {
      throw new Error('Failed to upgrade pip for Home Assistant.');
    }

    const install = spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', ...pipInstallArgs], {
      stdio: 'inherit',
    });
    if (install.status !== 0) {
      throw new Error('Failed to install Home Assistant Core.');
    }

    const josepyFix = spawnSync(
      venvPython,
      ['-m', 'pip', 'install', '--upgrade', 'josepy<2.0.0'],
      { stdio: 'inherit' }
    );
    if (josepyFix.status !== 0) {
      throw new Error('Failed to apply josepy compatibility fix.');
    }

    const josepyCheck = spawnSync(
      venvPython,
      ['-c', 'import josepy; import sys; sys.exit(0 if hasattr(josepy, "ComparableX509") else 1)'],
      { stdio: 'ignore' }
    );
    if (josepyCheck.status !== 0) {
      throw new Error('Home Assistant dependency josepy is incompatible.');
    }
  }

  private async ensureConfig(): Promise<void> {
    const configDir = this.getConfigDir();
    const configPath = path.join(configDir, 'configuration.yaml');
    const themesDir = path.join(configDir, 'themes');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(themesDir, { recursive: true });

    const defaultConfig = this.buildDefaultConfig();
    if (!fs.existsSync(configPath)) {
      fs.writeFileSync(configPath, defaultConfig, 'utf8');
    }

    const ensureEmptyFile = (fileName: string) => {
      const filePath = path.join(configDir, fileName);
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, '# Auto-generated by Aglit\n', 'utf8');
      }
    };

    ensureEmptyFile('automations.yaml');
    ensureEmptyFile('scripts.yaml');
    ensureEmptyFile('scenes.yaml');
  }

  private async maybeAutoProvisionAdmin(): Promise<void> {
    if (process.env.AGLIT_HOME_ASSISTANT_AUTO_PROVISION !== '1') {
      return;
    }

    const venvPython = this.getVenvPython();
    if (!fs.existsSync(venvPython)) {
      return;
    }

    const scriptPath = this.resolveProvisionScriptPath();
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      throw new Error('Home Assistant provision script not found.');
    }

    const result = spawnSync(venvPython, [scriptPath], {
      env: {
        ...process.env,
        AGLIT_HA_CONFIG_DIR: this.getConfigDir(),
        PYTHONUNBUFFERED: '1',
      },
      encoding: 'utf8',
    });

    if (result.status !== 0) {
      throw new Error(result.stderr || 'Home Assistant provisioning failed.');
    }

    const payload = this.parseProvisionOutput(result.stdout || '');
    if (payload?.provisioned && payload.token) {
      const credentialStore = new SmartHomeCredentialStore();
      await credentialStore.setToken(String(payload.token));
    }
  }

  private parseProvisionOutput(output: string): Record<string, any> | null {
    const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length === 0) {
      return null;
    }
    const lastLine = lines[lines.length - 1];
    try {
      return JSON.parse(lastLine);
    } catch {
      return null;
    }
  }

  private buildDefaultConfig(): string {
    const { host, port } = this.resolveHostPort();
    return [
      '# Auto-generated by Aglit',
      'default_config:',
      '',
      'frontend:',
      '  themes: !include_dir_merge_named themes',
      '',
      'automation: !include automations.yaml',
      'script: !include scripts.yaml',
      'scene: !include scenes.yaml',
      '',
      'http:',
      `  server_host: ${host}`,
      `  server_port: ${port}`,
      '',
    ].join('\n');
  }

  private resolveHostPort(baseUrl?: string): { host: string; port: number } {
    const url = baseUrl || process.env.AGLIT_HOME_ASSISTANT_URL || DEFAULT_BASE_URL;
    try {
      const parsed = new URL(url);
      const port = parsed.port ? Number(parsed.port) : DEFAULT_PORT;
      const host = parsed.hostname || DEFAULT_HOST;
      return { host, port };
    } catch {
      return { host: DEFAULT_HOST, port: DEFAULT_PORT };
    }
  }

  private async waitForHealthy(baseUrl?: string): Promise<void> {
    const timeoutMs = 120_000;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.isHealthy(baseUrl)) {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw new Error('Home Assistant did not become ready in time.');
  }

  private async isHealthy(baseUrl?: string): Promise<boolean> {
    const url = baseUrl || DEFAULT_BASE_URL;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const response = await fetch(`${url.replace(/\/+$/, '')}/`, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeout);
      return response.ok || response.status === 401 || (response.status >= 300 && response.status < 400);
    } catch {
      return false;
    }
  }

  private getVenvDir(): string {
    return path.join(PathManager.getUserDataPath(), 'python-venvs', VENV_NAME);
  }

  private getVenvPython(): string {
    return path.join(this.getVenvDir(), 'bin', 'python3');
  }

  private getHassExecutable(): string {
    return path.join(this.getVenvDir(), 'bin', 'hass');
  }

  private getConfigDir(): string {
    return path.join(PathManager.getUserDataPath(), 'home-assistant');
  }

  private getLogPath(): string {
    return path.join(PathManager.getUserDataPath(), 'logs', 'home-assistant.log');
  }

  private findPreferredPython(): string | null {
    const candidates: string[] = [];
    if (process.platform === 'darwin') {
      candidates.push('/opt/homebrew/bin/python3.12');
      candidates.push('/opt/homebrew/bin/python3.11');
      candidates.push('/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11');
      candidates.push('/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12');
      candidates.push('/usr/local/bin/python3.11');
      candidates.push('/usr/local/bin/python3.12');
    }

    if (process.platform === 'linux') {
      candidates.push('/usr/bin/python3.12');
      candidates.push('/usr/bin/python3.11');
    }

    candidates.push('python3.12', 'python3.11', 'python3');

    for (const candidate of candidates) {
      try {
        const result = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 4000 });
        if (result.status === 0) {
          return candidate;
        }
      } catch {
        // Ignore
      }
    }
    return null;
  }

  private resolveHomeAssistantInstallArgs(): string[] {
    const version = process.env.AGLIT_HOME_ASSISTANT_VERSION?.trim();
    if (version) {
      return [`homeassistant==${version}`];
    }
    return ['homeassistant'];
  }

  private shouldManageLocalHomeAssistant(baseUrl?: string): boolean {
    if (process.env.AGLIT_HOME_ASSISTANT_AUTO_START === '0') {
      return false;
    }
    const resolved = baseUrl || process.env.AGLIT_HOME_ASSISTANT_URL || DEFAULT_BASE_URL;
    try {
      const url = new URL(resolved);
      return ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    } catch {
      return false;
    }
  }

  private resolveProvisionScriptPath(): string | null {
    const candidates: string[] = [];
    const cwd = process.cwd();

    if (cwd.endsWith('packages/desktop-app')) {
      candidates.push(path.resolve(cwd, 'api/scripts/home_assistant_provision.py'));
    } else {
      candidates.push(
        path.resolve(cwd, 'packages/desktop-app/api/scripts/home_assistant_provision.py')
      );
    }

    try {
      const appPath = PathManager.getAppInstallationPath();
      candidates.push(path.join(appPath, 'api/scripts/home_assistant_provision.py'));
      candidates.push(path.join(appPath, 'scripts/home_assistant_provision.py'));
    } catch {
      // ignore
    }

    const dir = __dirname;
    candidates.push(
      path.resolve(dir, '../../scripts/home_assistant_provision.py'),
      path.resolve(dir, '../../../scripts/home_assistant_provision.py'),
      path.resolve(dir, '../../../../scripts/home_assistant_provision.py')
    );

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }
}
