import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceConnectionInfo,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';
import type { HostAgentConfig } from '../config';
import type { HypervisorAdapter } from './hypervisor-adapter';

type WorkspaceRuntimeRecord = {
  definition: HostAgentWorkspaceDefinition;
  workspaceRootDir: string;
  diskPath: string;
  seedIsoPath: string;
  serialLogPath: string;
  qemuPidPath: string;
  websockifyPidPath: string;
  sshPort: number;
  vncPort: number;
  websockifyPort: number;
  runtimePort: number;
};

const nowIso = (): string => new Date().toISOString();

const sleep = async (ms: number): Promise<void> =>
  await new Promise(resolve => {
    setTimeout(resolve, ms);
  });

const stableHash = (value: string): number => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
};

const escapeForSingleQuotes = (value: string): string => value.replace(/'/g, `'\"'\"'`);

const buildBashScript = (lines: string[]): string => `set -euo pipefail\n${lines.join('\n')}\n`;

export class PodmanQemuHypervisorAdapter implements HypervisorAdapter {
  private readonly statuses = new Map<string, HostAgentWorkspaceStatus>();
  private readonly runtimes = new Map<string, WorkspaceRuntimeRecord>();
  private readonly usage = {
    runningWorkspaces: 0,
    cpuThreadsReserved: 0,
    memoryMbReserved: 0,
    diskGbReserved: 0,
  };

  constructor(private readonly config: HostAgentConfig) {}

  async getCapabilities(): Promise<WorkspaceHostCapabilities> {
    return {
      hostId: this.config.hostId,
      displayName: this.config.displayName,
      capacity: { ...this.config.capacity },
      usage: { ...this.usage },
      supportsSnapshots: false,
      supportedGuestImages: ['ubuntu-desktop-stable'],
    };
  }

  async createWorkspace(
    definition: HostAgentWorkspaceDefinition
  ): Promise<HostAgentWorkspaceStatus> {
    const existing = this.statuses.get(definition.workspaceId);
    if (existing) {
      return structuredClone(existing);
    }

    const runtime = await this.prepareWorkspaceRuntime(definition);
    this.runtimes.set(definition.workspaceId, runtime);

    this.usage.cpuThreadsReserved += definition.resources.vcpuCount;
    this.usage.memoryMbReserved += definition.resources.memoryMb;
    this.usage.diskGbReserved += definition.resources.diskGb;

    const status: HostAgentWorkspaceStatus = {
      workspaceId: definition.workspaceId,
      vmExternalId: `vm_${definition.workspaceId}`,
      state: 'stopped',
      persistentDiskPath: runtime.diskPath,
      connectionInfo: null,
      updatedAt: nowIso(),
    };
    this.statuses.set(definition.workspaceId, status);
    return structuredClone(status);
  }

  async startWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    const runtime = this.requireRuntime(workspaceId);
    await this.startWorkspaceRuntime(runtime);
    await this.waitForGuestReady(runtime);
    await this.ensureWebsockifyRunning(runtime);

    if (status.state !== 'running') {
      this.usage.runningWorkspaces += 1;
    }
    status.state = 'running';
    status.connectionInfo = this.buildConnectionInfo(workspaceId);
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async stopWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    const runtime = this.requireRuntime(workspaceId);
    await this.stopWebsockify(runtime);
    await this.stopWorkspaceRuntime(runtime);
    if (status.state === 'running') {
      this.usage.runningWorkspaces = Math.max(0, this.usage.runningWorkspaces - 1);
    }
    status.state = 'stopped';
    status.connectionInfo = null;
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async suspendWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return await this.stopWorkspace(workspaceId);
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const runtime = this.runtimes.get(workspaceId);
    const existing = this.statuses.get(workspaceId);
    const definition = runtime?.definition;
    if (runtime) {
      await this.stopWebsockify(runtime);
      await this.stopWorkspaceRuntime(runtime);
      await this.runPodmanMachineBash(
        buildBashScript([`rm -rf '${escapeForSingleQuotes(runtime.workspaceRootDir)}'`])
      );
      this.runtimes.delete(workspaceId);
    }
    if (existing?.state === 'running') {
      this.usage.runningWorkspaces = Math.max(0, this.usage.runningWorkspaces - 1);
    }
    if (definition) {
      this.usage.cpuThreadsReserved = Math.max(
        0,
        this.usage.cpuThreadsReserved - definition.resources.vcpuCount
      );
      this.usage.memoryMbReserved = Math.max(
        0,
        this.usage.memoryMbReserved - definition.resources.memoryMb
      );
      this.usage.diskGbReserved = Math.max(
        0,
        this.usage.diskGbReserved - definition.resources.diskGb
      );
    }
    this.statuses.delete(workspaceId);
  }

  async getWorkspaceStatus(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    const runtime = this.requireRuntime(workspaceId);
    const running = await this.isWorkspaceProcessRunning(runtime);
    if (running) {
      try {
        await this.ensureWebsockifyRunning(runtime);
        status.state = 'running';
        status.connectionInfo = this.buildConnectionInfo(workspaceId);
      } catch {
        status.state = 'failed';
        status.connectionInfo = null;
      }
    } else {
      status.state = status.state === 'failed' ? 'failed' : 'stopped';
      status.connectionInfo = null;
    }
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async snapshotWorkspace(workspaceId: string): Promise<HostAgentSnapshotResult> {
    this.requireStatus(workspaceId);
    return {
      workspaceId,
      snapshotId: `unsupported_${workspaceId}_${Date.now()}`,
      createdAt: nowIso(),
    };
  }

  async getNoVncProxyTarget(workspaceId: string): Promise<string | null> {
    const runtime = this.runtimes.get(workspaceId);
    if (runtime) {
      return `http://127.0.0.1:${runtime.websockifyPort}`;
    }
    const { websockifyPort } = this.getDerivedPorts(workspaceId);
    return `http://127.0.0.1:${websockifyPort}`;
  }

  async getRuntimeProxyTarget(workspaceId: string): Promise<string | null> {
    const runtime = this.runtimes.get(workspaceId);
    if (runtime) {
      return `http://127.0.0.1:${runtime.runtimePort}`;
    }
    const { runtimePort } = this.getDerivedPorts(workspaceId);
    return `http://127.0.0.1:${runtimePort}`;
  }

  private getDerivedPorts(workspaceId: string): {
    sshPort: number;
    vncPort: number;
    websockifyPort: number;
    runtimePort: number;
  } {
    const hash = stableHash(workspaceId);
    return {
      sshPort: 2200 + (hash % 1000),
      vncPort: 5900 + (hash % 1000),
      websockifyPort: 6100 + (hash % 1000),
      runtimePort: 7100 + (hash % 1000),
    };
  }

  private async prepareWorkspaceRuntime(
    definition: HostAgentWorkspaceDefinition
  ): Promise<WorkspaceRuntimeRecord> {
    const { sshPort, vncPort, websockifyPort, runtimePort } = this.getDerivedPorts(
      definition.workspaceId
    );
    const workspaceRootDir = `${this.config.workspaceRootDir}/${definition.workspaceId}`;
    const baseDir = `${this.config.workspaceRootDir.replace(/\/workspaces$/, '')}/base`;
    const runtime: WorkspaceRuntimeRecord = {
      definition,
      workspaceRootDir,
      diskPath: `${workspaceRootDir}/disk.qcow2`,
      seedIsoPath: `${workspaceRootDir}/seed.iso`,
      serialLogPath: `${workspaceRootDir}/serial.log`,
      qemuPidPath: `${workspaceRootDir}/qemu.pid`,
      websockifyPidPath: `${workspaceRootDir}/websockify.pid`,
      sshPort,
      vncPort,
      websockifyPort,
      runtimePort,
    };

    const publicKey = await this.ensureLocalSshKeypair();
    const script = buildBashScript([
      `BASE_DIR='${escapeForSingleQuotes(baseDir)}'`,
      `WORKSPACE_DIR='${escapeForSingleQuotes(runtime.workspaceRootDir)}'`,
      `mkdir -p "$BASE_DIR" "$WORKSPACE_DIR"`,
      `cd "$BASE_DIR"`,
      `if [ ! -f noble-server-cloudimg-amd64.img ]; then`,
      `  curl -LfO https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img`,
      `fi`,
      `rm -f '${escapeForSingleQuotes(runtime.diskPath)}'`,
      `qemu-img create -f qcow2 -F qcow2 -b "$BASE_DIR/noble-server-cloudimg-amd64.img" '${escapeForSingleQuotes(runtime.diskPath)}' ${definition.resources.diskGb}G >/dev/null`,
      `rm -f '${escapeForSingleQuotes(runtime.seedIsoPath)}'`,
      `cat > "$WORKSPACE_DIR/user-data" <<'EOF'`,
      this.buildUserData(definition.workspaceId, publicKey),
      `EOF`,
      `printf 'instance-id: ${escapeForSingleQuotes(definition.workspaceId)}\\nlocal-hostname: ${escapeForSingleQuotes(definition.workspaceId)}\\n' > "$WORKSPACE_DIR/meta-data"`,
      `cloud-localds '${escapeForSingleQuotes(runtime.seedIsoPath)}' "$WORKSPACE_DIR/user-data" "$WORKSPACE_DIR/meta-data"`,
    ]);

    await this.runPodmanMachineBash(script);
    return runtime;
  }

  private buildUserData(workspaceId: string, publicKey: string): string {
    const escapedWorkspaceId = workspaceId.replace(/'/g, '');
    return `#cloud-config
hostname: ${escapedWorkspaceId}
manage_etc_hosts: true
users:
  - default
  - name: aglit
    sudo: ALL=(ALL) NOPASSWD:ALL
    groups: sudo
    shell: /bin/bash
    lock_passwd: true
    ssh_authorized_keys:
      - ${publicKey}
package_update: true
packages:
  - xvfb
  - x11vnc
  - xfce4
  - xfce4-goodies
  - xfce4-terminal
  - plank
  - dbus-x11
  - libgtk-3-0
  - libnss3
  - libxss1
  - libasound2t64
  - libgbm1
  - libnotify4
  - libxtst6
  - wmctrl
  - xdotool
  - scrot
  - wget
  - curl
  - ca-certificates
mounts:
  - [aglit_runtime, /mnt/aglit-runtime, "9p", "trans=virtio,version=9p2000.L,ro", "0", "0"]
write_files:
  - path: /usr/local/bin/install-nodejs-22.sh
    permissions: '0755'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      if command -v node >/dev/null 2>&1; then
        NODE_MAJOR="$(node -p 'process.versions.node.split(\".\")[0]')"
        if [ "$NODE_MAJOR" -ge 22 ]; then
          exit 0
        fi
      fi
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      apt-get install -y nodejs
  - path: /usr/local/bin/install-aglit-desktop-app.sh
    permissions: '0755'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      export HOME=/home/aglit
      export SHELL_ROOT=/home/aglit/.local/aglit-ai-shell
      if [ -x "$SHELL_ROOT/node_modules/.bin/electron" ]; then
        exit 0
      fi
      rm -rf "$SHELL_ROOT"
      mkdir -p "$SHELL_ROOT"
      cat >"$SHELL_ROOT/package.json" <<'JSON'
      {
        "name": "aglit-ai-linux-shell",
        "private": true,
        "version": "5.0.63",
        "description": "Aglit AI Linux desktop shell",
        "main": "main.js"
      }
      JSON
      cat >"$SHELL_ROOT/main.js" <<'NODE'
      const { app, BrowserWindow } = require('electron');
      const path = require('path');

      const visibleUrl = process.env.AGLIT_DESKTOP_APP_URL || 'http://127.0.0.1:49118/';
      const workspaceId = (process.env.AGLIT_VM_WORKSPACE_ID || '').trim();
      const remoteOrigin =
        (process.env.AGLIT_WORKSPACE_CHATS_SERVER_URL || '').trim() || 'http://127.0.0.1:49117';
      const hostRuntimeApiKey =
        (process.env.AGLIT_PUBLIC_RUNTIME_API_KEY || process.env.AGLIT_API_KEY || '').trim();
      const hostUrlRaw =
        process.env.AGLIT_LOCAL_REMOTE_DESKTOP_HOST_URL ||
        'http://127.0.0.1:49118/host-remote-desktop';
      const hostUrl = (() => {
        try {
          const url = new URL(hostUrlRaw);
          if (workspaceId && !url.searchParams.has('workspaceId')) {
            url.searchParams.set('workspaceId', workspaceId);
          }
          if (hostRuntimeApiKey) {
            const hasApiKey = url.searchParams.has('apiKey') || url.searchParams.has('api_key');
            if (!hasApiKey) {
              url.searchParams.set('apiKey', hostRuntimeApiKey);
            }
          }
          if (remoteOrigin && !url.searchParams.has('remoteOrigin')) {
            url.searchParams.set('remoteOrigin', remoteOrigin);
          }
          return url.toString();
        } catch {
          return hostUrlRaw;
        }
      })();
      const iconPath = '/mnt/aglit-runtime/assets/icons/linux-icon.png';

      let mainWindow = null;
      let hostWindow = null;

      app.commandLine.appendSwitch('no-sandbox');
      app.commandLine.appendSwitch('disable-dev-shm-usage');

      function createMainWindow() {
        mainWindow = new BrowserWindow({
          width: 1440,
          height: 920,
          minWidth: 1100,
          minHeight: 720,
          backgroundColor: '#0f172a',
          autoHideMenuBar: true,
          title: 'Aglit AI',
          icon: iconPath,
          webPreferences: {
            contextIsolation: true,
            sandbox: false,
          },
        });
        void mainWindow.loadURL(visibleUrl);
      }

      function createHostWindow() {
        hostWindow = new BrowserWindow({
          width: 1280,
          height: 800,
          show: false,
          backgroundColor: '#020617',
          title: 'Aglit AI Host',
          webPreferences: {
            contextIsolation: true,
            sandbox: false,
          },
        });
        void hostWindow.loadURL(hostUrl);
      }

      app.whenReady().then(() => {
        createMainWindow();
        createHostWindow();
      });

      app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') {
          app.quit();
        }
      });

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow();
          createHostWindow();
        }
      });
      NODE
      cd "$SHELL_ROOT"
      npm install --no-fund --no-audit --omit=dev electron@30.0.9
      if [ -f "$SHELL_ROOT/node_modules/electron/dist/chrome-sandbox" ]; then
        chown root:root "$SHELL_ROOT/node_modules/electron/dist/chrome-sandbox"
        chmod 4755 "$SHELL_ROOT/node_modules/electron/dist/chrome-sandbox"
      fi
  - path: /usr/local/bin/start-aglit-openbox.sh
    permissions: '0755'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      export DISPLAY=:0
      export HOME=/home/aglit
      cd /home/aglit
      mkdir -p /home/aglit/.config/autostart
      cat >/home/aglit/.config/autostart/plank.desktop <<'DESKTOP'
      [Desktop Entry]
      Type=Application
      Name=Plank
      Exec=plank
      X-GNOME-Autostart-enabled=true
      NoDisplay=false
      DESKTOP
      cat >/home/aglit/.config/autostart/aglit-ai.desktop <<'DESKTOP'
      [Desktop Entry]
      Type=Application
      Name=Aglit AI
      Exec=/usr/local/bin/start-aglit-desktop-app.sh
      Icon=/mnt/aglit-runtime/assets/icons/linux-icon.png
      Terminal=false
      Categories=Development;Utility;
      StartupNotify=true
      X-GNOME-Autostart-enabled=true
      NoDisplay=false
      DESKTOP
      chown -R aglit:aglit /home/aglit/.config
      exec dbus-run-session startxfce4
  - path: /usr/local/bin/start-aglit-desktop-app.sh
    permissions: '0755'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      export DISPLAY=:0
      export HOME=/home/aglit
      export ELECTRON_DISABLE_SECURITY_WARNINGS=true
      export AGLIT_DESKTOP_APP_URL="\${AGLIT_DESKTOP_APP_URL:-http://127.0.0.1:49118/}"
      export AGLIT_VM_WORKSPACE_ID="\${AGLIT_VM_WORKSPACE_ID:-${escapeForSingleQuotes(workspaceId)}}"
      export AGLIT_WORKSPACE_CHATS_SERVER_URL="\${AGLIT_WORKSPACE_CHATS_SERVER_URL:-http://127.0.0.1:49117}"
      export AGLIT_LOCAL_REMOTE_DESKTOP_HOST_URL="\${AGLIT_LOCAL_REMOTE_DESKTOP_HOST_URL:-http://127.0.0.1:49118/host-remote-desktop}"
      export SHELL_ROOT=/home/aglit/.local/aglit-ai-shell
      exec "$SHELL_ROOT/node_modules/.bin/electron" "$SHELL_ROOT/main.js"
  - path: /usr/local/bin/start-aglit-remote-runtime.sh
    permissions: '0755'
    content: |
      #!/usr/bin/env bash
      set -euo pipefail
      export DISPLAY=:0
      export HOME=/home/aglit
      export NODE_ENV=production
      export AGLIT_IS_PACKAGED=1
      export REMOTE_ACCESS_SERVER_PORT=49118
      export SERVER_PORT="\${REMOTE_ACCESS_SERVER_PORT}"
      export REMOTE_ACCESS_HOST=0.0.0.0
      export AGLIT_LOG_LEVEL=warn
      cd /mnt/aglit-runtime/packages/desktop-app
      exec /usr/bin/env node <<'NODE'
      (async () => {
        try {
          console.log('[remote-access-local-compiled] starting bootstrap');
          const { bootstrapServices } = require('./api/dist/src/bootstrap.js');
          const { startRemoteAccessServer } = require('./api/dist/src/remote-access-server.js');
          const port = Number.parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
          const host = process.env.REMOTE_ACCESS_HOST || '0.0.0.0';
          await bootstrapServices({ skipWarmup: true });
          console.log('[remote-access-local-compiled] bootstrap complete, starting remote access server');
          await startRemoteAccessServer({ port, host });
        } catch (error) {
          console.error('[remote-access-local-compiled] failed to start:', error);
          process.exit(1);
        }
      })();
      NODE
  - path: /etc/systemd/system/aglit-xvfb.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Aglit Xvfb
      After=network-online.target
      Wants=network-online.target

      [Service]
      User=aglit
      Environment=HOME=/home/aglit
      ExecStart=/usr/bin/Xvfb :0 -screen 0 1280x800x24
      Restart=always
      RestartSec=2

      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/aglit-openbox.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Aglit Desktop Session
      After=aglit-xvfb.service network-online.target
      Wants=aglit-xvfb.service network-online.target

      [Service]
      User=aglit
      Environment=HOME=/home/aglit
      Environment=DISPLAY=:0
      ExecStart=/usr/local/bin/start-aglit-openbox.sh
      Restart=always
      RestartSec=2

      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/aglit-vnc.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Aglit x11vnc Server
      After=aglit-xvfb.service
      Wants=aglit-xvfb.service

      [Service]
      User=aglit
      Environment=HOME=/home/aglit
      ExecStart=/usr/bin/x11vnc -display :0 -forever -shared -nopw -rfbport 5900
      Restart=always
      RestartSec=2

      [Install]
      WantedBy=multi-user.target
  - path: /usr/share/applications/aglit-ai.desktop
    permissions: '0644'
    content: |
      [Desktop Entry]
      Type=Application
      Name=Aglit AI
      Comment=Aglit AI Desktop
      Exec=/usr/local/bin/start-aglit-desktop-app.sh
      Icon=/mnt/aglit-runtime/assets/icons/linux-icon.png
      Terminal=false
      Categories=Development;Utility;
      StartupNotify=true
  - path: /etc/systemd/system/aglit-desktop-app.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Aglit AI Desktop App
      After=aglit-openbox.service aglit-remote-runtime.service network-online.target
      Wants=aglit-openbox.service aglit-remote-runtime.service network-online.target

      [Service]
      User=aglit
      Environment=HOME=/home/aglit
      Environment=DISPLAY=:0
      ExecStartPre=/usr/local/bin/install-aglit-desktop-app.sh
      ExecStart=/usr/local/bin/start-aglit-desktop-app.sh
      Restart=always
      RestartSec=5

      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/aglit-remote-runtime.service
    permissions: '0644'
    content: |
      [Unit]
      Description=Aglit Remote Runtime
      After=aglit-openbox.service network-online.target
      Wants=aglit-openbox.service network-online.target
      RequiresMountsFor=/mnt/aglit-runtime

      [Service]
      User=aglit
      Environment=HOME=/home/aglit
      Environment=DISPLAY=:0
      ExecStart=/usr/local/bin/start-aglit-remote-runtime.sh
      Restart=always
      RestartSec=5

      [Install]
      WantedBy=multi-user.target
runcmd:
  - chown -R aglit:aglit /home/aglit
  - mkdir -p /mnt/aglit-runtime
  - mount -a || true
  - /usr/local/bin/install-nodejs-22.sh
  - sudo -u aglit /usr/local/bin/install-aglit-desktop-app.sh
  - systemctl daemon-reload
  - systemctl enable --now aglit-xvfb.service
  - systemctl enable --now aglit-openbox.service
  - systemctl enable --now aglit-vnc.service
  - systemctl enable --now aglit-remote-runtime.service
  - systemctl enable --now aglit-desktop-app.service
`;
  }

  private async startWorkspaceRuntime(runtime: WorkspaceRuntimeRecord): Promise<void> {
    const script = buildBashScript([
      `WORKSPACE_DIR='${escapeForSingleQuotes(runtime.workspaceRootDir)}'`,
      `QEMU_PID='${escapeForSingleQuotes(runtime.qemuPidPath)}'`,
      `if [ -f "$QEMU_PID" ] && kill -0 "$(cat "$QEMU_PID")" 2>/dev/null; then`,
      `  exit 0`,
      `fi`,
      `rm -f "$QEMU_PID"`,
      `qemu-system-x86_64 \\`,
      `  -enable-kvm -cpu host -m ${runtime.definition.resources.memoryMb} -smp ${runtime.definition.resources.vcpuCount} \\`,
      `  -name '${escapeForSingleQuotes(runtime.definition.workspaceId)}' \\`,
      `  -drive if=virtio,file='${escapeForSingleQuotes(runtime.diskPath)}',format=qcow2 \\`,
      `  -drive if=virtio,file='${escapeForSingleQuotes(runtime.seedIsoPath)}',format=raw,media=cdrom \\`,
      `  -netdev user,id=n1,hostfwd=tcp::${runtime.sshPort}-:22,hostfwd=tcp::${runtime.vncPort}-:5900,hostfwd=tcp::${runtime.runtimePort}-:49118 \\`,
      `  -device virtio-net-pci,netdev=n1 \\`,
      `  -virtfs local,path='${escapeForSingleQuotes(this.config.runtimeShareDir)}',mount_tag=aglit_runtime,security_model=none,readonly=on \\`,
      `  -display none \\`,
      `  -monitor none \\`,
      `  -pidfile "$QEMU_PID" \\`,
      `  -daemonize \\`,
      `  -serial file:'${escapeForSingleQuotes(runtime.serialLogPath)}'`,
    ]);
    await this.runPodmanMachineBash(script);
  }

  private async stopWorkspaceRuntime(runtime: WorkspaceRuntimeRecord): Promise<void> {
    const script = buildBashScript([
      `QEMU_PID='${escapeForSingleQuotes(runtime.qemuPidPath)}'`,
      `if [ -f "$QEMU_PID" ]; then`,
      `  kill "$(cat "$QEMU_PID")" 2>/dev/null || true`,
      `  rm -f "$QEMU_PID"`,
      `fi`,
    ]);
    await this.runPodmanMachineBash(script);
  }

  private async startWebsockify(runtime: WorkspaceRuntimeRecord): Promise<void> {
    const script = buildBashScript([
      `PID_FILE='${escapeForSingleQuotes(runtime.websockifyPidPath)}'`,
      `LOG_FILE='/tmp/${escapeForSingleQuotes(runtime.definition.workspaceId)}-novnc.log'`,
      `if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then`,
      `  exit 0`,
      `fi`,
      `rm -f "$PID_FILE"`,
      `WEBSOCKIFY_BIN="$(command -v websockify || true)"`,
      `if [ -z "$WEBSOCKIFY_BIN" ]; then`,
      `  echo 'websockify is not installed or not in PATH' > "$LOG_FILE"`,
      `  exit 1`,
      `fi`,
      `"$WEBSOCKIFY_BIN" --web /usr/share/novnc 0.0.0.0:${runtime.websockifyPort} 127.0.0.1:${runtime.vncPort} >"$LOG_FILE" 2>&1 < /dev/null &`,
      `echo $! > "$PID_FILE"`,
      `sleep 1`,
      `kill -0 "$(cat "$PID_FILE")"`,
    ]);
    await this.runPodmanMachineBash(script);
  }

  private async stopWebsockify(runtime: WorkspaceRuntimeRecord): Promise<void> {
    const script = buildBashScript([
      `PID_FILE='${escapeForSingleQuotes(runtime.websockifyPidPath)}'`,
      `if [ -f "$PID_FILE" ]; then`,
      `  kill "$(cat "$PID_FILE")" 2>/dev/null || true`,
      `  rm -f "$PID_FILE"`,
      `fi`,
    ]);
    await this.runPodmanMachineBash(script);
  }

  private async waitForGuestReady(runtime: WorkspaceRuntimeRecord): Promise<void> {
    await this.waitForLocalPort(runtime.sshPort, 180_000);
    await this.runGuestSsh(
      runtime,
      'cloud-init status --wait >/dev/null && systemctl is-active aglit-xvfb aglit-openbox aglit-vnc aglit-remote-runtime aglit-desktop-app >/dev/null',
      240_000
    );
    await this.waitForLocalPort(runtime.vncPort, 60_000);
    await this.waitForLocalPort(runtime.runtimePort, 60_000);
    await this.ensureWebsockifyRunning(runtime);
  }

  private async ensureWebsockifyRunning(runtime: WorkspaceRuntimeRecord): Promise<void> {
    if (await this.isLocalPortOpen(runtime.websockifyPort)) {
      return;
    }
    await this.startWebsockify(runtime);
    await this.waitForLocalPort(runtime.websockifyPort, 60_000);
  }

  private async waitForLocalPort(port: number, timeoutMs: number): Promise<void> {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (await this.isLocalPortOpen(port)) {
        return;
      }
      await sleep(2_000);
    }
    throw new Error(`Timed out waiting for localhost:${port}`);
  }

  private async isLocalPortOpen(port: number): Promise<boolean> {
    try {
      await this.runLocalCommand(process.execPath, [
        '-e',
        `const net=require('net');const socket=net.connect(${port},'127.0.0.1');socket.once('connect',()=>{socket.end();process.exit(0);});socket.once('error',()=>process.exit(1));setTimeout(()=>process.exit(1),1000);`,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  private async isWorkspaceProcessRunning(runtime: WorkspaceRuntimeRecord): Promise<boolean> {
    try {
      await this.runPodmanMachineBash(
        buildBashScript([
          `QEMU_PID='${escapeForSingleQuotes(runtime.qemuPidPath)}'`,
          `test -f "$QEMU_PID"`,
          `kill -0 "$(cat "$QEMU_PID")"`,
        ])
      );
      return true;
    } catch {
      return false;
    }
  }

  private buildConnectionInfo(workspaceId: string): WorkspaceConnectionInfo {
    const runtime = this.requireRuntime(workspaceId);
    const baseUrl =
      this.config.publicBaseUrl ||
      `http://${this.config.bindHost === '0.0.0.0' ? '127.0.0.1' : this.config.bindHost}:${this.config.port}`;
    return {
      workspaceId,
      protocol: 'none',
      url: `${baseUrl}/v1/workspaces/${encodeURIComponent(workspaceId)}/runtime`,
      token: null,
      expiresAt: null,
      agentApiBaseUrl: `http://127.0.0.1:${runtime.runtimePort}`,
    };
  }

  private async ensureLocalSshKeypair(): Promise<string> {
    const sshDir = path.join(os.homedir(), '.ssh');
    const privateKeyPath = path.join(sshDir, 'id_ed25519');
    const publicKeyPath = `${privateKeyPath}.pub`;
    try {
      const publicKey = (await fs.readFile(publicKeyPath, 'utf8')).trim();
      if (publicKey) {
        return publicKey;
      }
    } catch {}

    await fs.mkdir(sshDir, { recursive: true });
    await this.runLocalCommand('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', privateKeyPath]);
    return (await fs.readFile(publicKeyPath, 'utf8')).trim();
  }

  private async runGuestSsh(
    runtime: WorkspaceRuntimeRecord,
    command: string,
    timeoutMs: number
  ): Promise<void> {
    await this.runLocalCommand(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        'UserKnownHostsFile=/dev/null',
        '-o',
        'LogLevel=ERROR',
        '-p',
        String(runtime.sshPort),
        'aglit@127.0.0.1',
        command,
      ],
      timeoutMs
    );
  }

  private async runPodmanMachineBash(script: string, timeoutMs = 300_000): Promise<string> {
    const encodedScript = Buffer.from(script, 'utf8').toString('base64');
    const wrappedCommand = `printf '%s' '${encodedScript}' | base64 -d | bash`;
    if (process.platform === 'win32') {
      return await this.runLocalCommand(
        'wsl',
        ['-d', this.config.podmanMachineName, '--', 'bash', '-lc', wrappedCommand],
        timeoutMs
      );
    }
    return await this.runLocalCommand('bash', ['-lc', wrappedCommand], timeoutMs);
  }

  private async runLocalCommand(
    command: string,
    args: string[],
    timeoutMs = 120_000
  ): Promise<string> {
    return await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Command timed out: ${command} ${args.join(' ')}`));
      }, timeoutMs);

      child.stdout.on('data', chunk => {
        stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.stderr.on('data', chunk => {
        stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });

      child.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });

      child.on('exit', code => {
        clearTimeout(timer);
        const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (code === 0) {
          resolve(stdout);
          return;
        }
        reject(new Error(stderr || stdout || `Command failed with exit code ${code}`));
      });
    });
  }

  private requireStatus(workspaceId: string): HostAgentWorkspaceStatus {
    const status = this.statuses.get(workspaceId);
    if (!status) {
      throw new Error(`Workspace ${workspaceId} is not known on host ${this.config.hostId}`);
    }
    return status;
  }

  private requireRuntime(workspaceId: string): WorkspaceRuntimeRecord {
    const runtime = this.runtimes.get(workspaceId);
    if (!runtime) {
      throw new Error(`Workspace ${workspaceId} runtime metadata is missing`);
    }
    return runtime;
  }
}
