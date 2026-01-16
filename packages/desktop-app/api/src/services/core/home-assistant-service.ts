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
const PID_FILE_NAME = 'hass.pid';

type HomeAssistantStatus = 'stopped' | 'starting' | 'running' | 'error';

@singleton()
export class HomeAssistantService {
  private process: ChildProcessWithoutNullStreams | null = null;
  private status: HomeAssistantStatus = 'stopped';
  private startPromise: Promise<void> | null = null;
  private usingHelper = false;

  async ensureRunning(baseUrl?: string): Promise<void> {
    if (!this.shouldManageLocalHomeAssistant(baseUrl)) {
      return;
    }
    if (await this.isHealthy(baseUrl)) {
      const helperExecutable = this.getHomeAssistantHelper();
      if (await this.shouldRestartWithHelper(baseUrl, helperExecutable)) {
        const { port } = this.resolveHostPort(baseUrl);
        await this.stopExternalProcess(port);
        await this.start(baseUrl);
      }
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

        // Kill any orphaned processes before starting a new one
        await this.killAllOrphanedProcesses();

        const { host, port } = this.resolveHostPort(baseUrl);
        await this.stopExternalProcess(port);
        const hassExecutable = this.getHassExecutable();
        const helperExecutable = this.getHomeAssistantHelper();
        const logPath = this.getLogPath();
        const configDir = this.getConfigDir();

        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        const logStream = fs.createWriteStream(logPath, { flags: 'a' });

        const command = helperExecutable || hassExecutable;
        const args = helperExecutable
          ? ['--hass', hassExecutable, '--config', configDir]
          : ['-c', configDir];
        this.usingHelper = Boolean(helperExecutable);

        this.process = spawn(command, args, {
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            HASS_HTTP_HOST: host,
          },
        });

        // Save PID to file for recovery after restarts
        if (this.process.pid) {
          this.writePidFile(this.process.pid);
        }

        this.process.stdout.on('data', chunk => logStream.write(chunk));
        this.process.stderr.on('data', chunk => logStream.write(chunk));

        this.process.on('exit', (code, signal) => {
          logStream.write(
            `\n[HomeAssistant] Exited with code=${code ?? 'null'} signal=${signal ?? 'null'}\n`
          );
          this.process = null;
          this.status = 'stopped';
          this.usingHelper = false;
          this.deletePidFile();
        });

        await this.waitForHealthy(baseUrl);
        this.status = 'running';
      } catch (error) {
        this.status = 'error';
        this.process = null;
        this.deletePidFile();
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
      this.deletePidFile();
      return;
    }
    this.process.kill('SIGTERM');
    this.process = null;
    this.status = 'stopped';
    this.usingHelper = false;
    this.deletePidFile();
  }

  getStatus(): HomeAssistantStatus {
    return this.status;
  }

  async ensureAccessToken(): Promise<void> {
    if (!this.shouldManageLocalHomeAssistant()) {
      return;
    }
    if (!(await this.isTokenMissing())) {
      return;
    }

    await this.ensureConfig();
    await this.ensureInstalled();
    const provisioned = await this.maybeAutoProvisionAdmin(true);
    if (provisioned) {
      const { port } = this.resolveHostPort();
      if (this.process) {
        await this.stop();
        await this.start();
      } else if (await this.isHealthy()) {
        await this.stopExternalProcess(port);
        await this.start();
      }
    }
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
        [
          '-c',
          'import josepy; import sys; sys.exit(0 if hasattr(josepy, "ComparableX509") else 1)',
        ],
        { stdio: 'ignore' }
      );
      if (josepyCheck.status === 0) {
        this.applyGoveeLocalPortFallback();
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

    const install = spawnSync(
      venvPython,
      ['-m', 'pip', 'install', '--upgrade', ...pipInstallArgs],
      {
        stdio: 'inherit',
      }
    );
    if (install.status !== 0) {
      throw new Error('Failed to install Home Assistant Core.');
    }

    const josepyFix = spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'josepy<2.0.0'], {
      stdio: 'inherit',
    });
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

    this.applyGoveeLocalPortFallback();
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

  private async maybeAutoProvisionAdmin(force = false): Promise<boolean> {
    if (process.env.AGLIT_HOME_ASSISTANT_AUTO_PROVISION === '0') {
      return false;
    }
    if (!force && process.env.AGLIT_HOME_ASSISTANT_AUTO_PROVISION !== '1') {
      return false;
    }
    const tokenMissing = Boolean(await this.isTokenMissing());
    if (!tokenMissing) {
      return false;
    }

    const venvPython = this.getVenvPython();
    if (!fs.existsSync(venvPython)) {
      return false;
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
      return true;
    }
    return false;
  }

  private async isTokenMissing(): Promise<boolean> {
    const credentialStore = new SmartHomeCredentialStore();
    const token = await credentialStore.getToken();
    return !token;
  }

  private parseProvisionOutput(output: string): Record<string, any> | null {
    const lines = output
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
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

  private async shouldRestartWithHelper(
    baseUrl: string | undefined,
    helperExecutable: string | null
  ): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }
    if (!helperExecutable || process.env.AGLIT_HOME_ASSISTANT_FORCE_HELPER === '0') {
      return false;
    }
    if (this.process) {
      return !this.usingHelper;
    }

    const { port } = this.resolveHostPort(baseUrl);
    const pids = this.findListeningPids(port);
    for (const pid of pids) {
      const command = this.getProcessCommand(pid);
      if (!command || !this.isHomeAssistantCommand(command, this.getConfigDir())) {
        continue;
      }
      const normalized = command.toLowerCase();
      const helperName = path.basename(helperExecutable).toLowerCase();
      if (
        !normalized.includes(helperName) &&
        !normalized.includes('aglithomeassistanthelper.app')
      ) {
        return true;
      }
      return false;
    }

    return false;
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
      return (
        response.ok || response.status === 401 || (response.status >= 300 && response.status < 400)
      );
    } catch {
      return false;
    }
  }

  private async stopExternalProcess(port: number): Promise<void> {
    const pids = this.findListeningPids(port);
    if (pids.length === 0) {
      return;
    }

    const configDir = this.getConfigDir();
    for (const pid of pids) {
      const command = this.getProcessCommand(pid);
      if (!command || !this.isHomeAssistantCommand(command, configDir)) {
        continue;
      }
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Ignore if already stopped.
      }
    }

    const timeoutMs = 5000;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!this.findListeningPids(port).length) {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }

  private findListeningPids(port: number): number[] {
    if (process.platform === 'win32') {
      return [];
    }
    const result = spawnSync('lsof', ['-iTCP:' + port, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      timeout: 3000,
    });
    if (result.status !== 0 || !result.stdout) {
      return [];
    }
    return result.stdout
      .split(/\s+/)
      .map(value => Number(value.trim()))
      .filter(value => Number.isFinite(value) && value > 0);
  }

  private getProcessCommand(pid: number): string | null {
    if (process.platform === 'win32') {
      return null;
    }
    const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 2000,
    });
    if (result.status !== 0) {
      return null;
    }
    return result.stdout.trim();
  }

  private isHomeAssistantCommand(command: string, configDir: string): boolean {
    const lower = command.toLowerCase();
    return (
      (lower.includes('homeassistant') || lower.includes('hass')) &&
      lower.includes(configDir.toLowerCase())
    );
  }

  private getVenvDir(): string {
    return path.join(PathManager.getAppInstallationPath(), 'python-venvs', VENV_NAME);
  }

  private getVenvPython(): string {
    return path.join(this.getVenvDir(), 'bin', 'python3');
  }

  private getHassExecutable(): string {
    return path.join(this.getVenvDir(), 'bin', 'hass');
  }

  private getHomeAssistantHelper(): string | null {
    if (process.platform !== 'darwin') {
      return null;
    }
    const candidates = PathManager.getHomeAssistantHelperCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private getConfigDir(): string {
    return path.join(PathManager.getUserDataPath(), 'home-assistant');
  }

  private getLogPath(): string {
    return path.join(PathManager.getUserDataPath(), 'logs', 'home-assistant.log');
  }

  private getPidFilePath(): string {
    return path.join(this.getConfigDir(), PID_FILE_NAME);
  }

  private writePidFile(pid: number): void {
    try {
      fs.writeFileSync(this.getPidFilePath(), String(pid), 'utf8');
    } catch {
      // Best effort - ignore failures
    }
  }

  private readPidFile(): number | null {
    try {
      const content = fs.readFileSync(this.getPidFilePath(), 'utf8').trim();
      const pid = parseInt(content, 10);
      return Number.isFinite(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  private deletePidFile(): void {
    try {
      fs.unlinkSync(this.getPidFilePath());
    } catch {
      // Ignore if doesn't exist
    }
  }

  private isProcessRunning(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Kill ALL Home Assistant processes using our config directory,
   * not just those listening on the port. This handles orphaned processes.
   */
  private async killAllOrphanedProcesses(): Promise<void> {
    if (process.platform === 'win32') {
      return;
    }

    const configDir = this.getConfigDir();

    // First, try to kill the process from the PID file
    const savedPid = this.readPidFile();
    if (savedPid && this.isProcessRunning(savedPid)) {
      try {
        process.kill(savedPid, 'SIGTERM');
      } catch {
        // Ignore
      }
    }

    // Find all hass processes using our config directory
    const result = spawnSync('pgrep', ['-f', `hass.*${configDir}`], {
      encoding: 'utf8',
      timeout: 5000,
    });

    if (result.status === 0 && result.stdout) {
      const pids = result.stdout
        .split(/\s+/)
        .map(s => parseInt(s.trim(), 10))
        .filter(pid => Number.isFinite(pid) && pid > 0);

      for (const pid of pids) {
        // Don't kill our own managed process if it exists
        if (this.process && this.process.pid === pid) {
          continue;
        }
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // Ignore if already dead
        }
      }
    }

    // Also find by the helper app if on macOS
    if (process.platform === 'darwin') {
      const helperResult = spawnSync('pgrep', ['-f', `AglitHomeAssistantHelper.*${configDir}`], {
        encoding: 'utf8',
        timeout: 5000,
      });

      if (helperResult.status === 0 && helperResult.stdout) {
        const pids = helperResult.stdout
          .split(/\s+/)
          .map(s => parseInt(s.trim(), 10))
          .filter(pid => Number.isFinite(pid) && pid > 0);

        for (const pid of pids) {
          if (this.process && this.process.pid === pid) {
            continue;
          }
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // Ignore
          }
        }
      }
    }

    this.deletePidFile();

    // Wait briefly for processes to terminate
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  private applyGoveeLocalPortFallback(): void {
    try {
      const venvLib = this.getVenvLibPath();
      if (!venvLib) {
        return;
      }
      const controllerPath = path.join(
        venvLib,
        'site-packages',
        'govee_local_api',
        'controller.py'
      );
      if (!fs.existsSync(controllerPath)) {
        return;
      }

      const current = fs.readFileSync(controllerPath, 'utf8');
      if (
        current.includes('AGLIT_GOVEE_PORT_FALLBACK') &&
        current.includes('AGLIT_GOVEE_BROADCAST_FALLBACK')
      ) {
        return;
      }

      const target = `    async def start(self):
        self._transport, self._protocol = await self._loop.create_datagram_endpoint(
            lambda: self, local_addr=(self._listening_address, self._listening_port)
        )

        if self._discovery_enabled:
            self.send_discovery_message()
        if self._update_enabled:
            self.send_update_message()
`;

      const replacement = `    async def start(self):
        # AGLIT_GOVEE_PORT_FALLBACK: retry with an ephemeral port if 4002 is taken.
        try:
            self._transport, self._protocol = await self._loop.create_datagram_endpoint(
                lambda: self, local_addr=(self._listening_address, self._listening_port)
            )
        except OSError as exc:
            if self._listening_port == LISTENING_PORT:
                self._listening_port = 0
                self._transport, self._protocol = await self._loop.create_datagram_endpoint(
                    lambda: self, local_addr=(self._listening_address, self._listening_port)
                )
            else:
                raise exc

        if self._discovery_enabled:
            self.send_discovery_message()
        if self._update_enabled:
            self.send_update_message()
`;

      let updated = current;
      if (current.includes(target)) {
        updated = updated.replace(target, replacement);
      }

      if (!updated.includes('AGLIT_GOVEE_BROADCAST_FALLBACK')) {
        const discoveryTarget = `    def send_discovery_message(self) -> None:
        message: ScanMessage = ScanMessage()
        if self._transport:
            self._transport.sendto(
                bytes(message), (self._broadcast_address, self._broadcast_port)
            )

            if self._discovery_enabled:
                self._discovery_handle = self._loop.call_later(
                    self._discovery_interval, self.send_discovery_message
                )
`;

        const discoveryReplacement = `    def send_discovery_message(self) -> None:
        # AGLIT_GOVEE_BROADCAST_FALLBACK: send discovery to multicast + broadcast.
        message: ScanMessage = ScanMessage()
        if self._transport:
            try:
                sock = self._transport.get_extra_info("socket")
                if sock:
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            except OSError:
                pass

            targets = {
                (self._broadcast_address, self._broadcast_port),
                ("255.255.255.255", self._broadcast_port),
            }

            try:
                local_ip = self._listening_address
                if local_ip and local_ip not in ("0.0.0.0", "127.0.0.1") and "." in local_ip:
                    parts = local_ip.split(".")
                    if len(parts) == 4:
                        subnet_broadcast = ".".join(parts[:3] + ["255"])
                        targets.add((subnet_broadcast, self._broadcast_port))
            except Exception:
                pass

            for target in targets:
                try:
                    self._transport.sendto(bytes(message), target)
                except OSError:
                    continue

            if self._discovery_enabled:
                self._discovery_handle = self._loop.call_later(
                    self._discovery_interval, self.send_discovery_message
                )
`;

        if (updated.includes(discoveryTarget)) {
          updated = updated.replace(discoveryTarget, discoveryReplacement);
        }
      }

      if (updated !== current) {
        fs.writeFileSync(controllerPath, updated, 'utf8');
      }
    } catch {
      // Best-effort patch; ignore failures.
    }
  }

  private getVenvLibPath(): string | null {
    try {
      const libRoot = path.join(this.getVenvDir(), 'lib');
      if (!fs.existsSync(libRoot)) {
        return null;
      }
      const candidates = fs.readdirSync(libRoot).filter(entry => entry.startsWith('python3.'));
      if (candidates.length === 0) {
        return null;
      }
      return path.join(libRoot, candidates[0]);
    } catch {
      return null;
    }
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
