'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function buildRemoteDesktopTurn(platform, arch) {
  const goos = { darwin: 'darwin', win32: 'windows' }[platform];
  const goarch = { arm64: 'arm64', x64: 'amd64' }[arch];
  if (!goos || !goarch) throw new Error(`Unsupported remote desktop TURN target: ${platform}/${arch}`);

  const desktop = path.resolve(__dirname, '..');
  const executable = process.platform === 'win32' ? 'go.exe' : 'go';
  const tools = path.join(os.homedir(), '.aglit-ai', 'toolchains', 'go1.26.10');
  const go = [path.join(tools, 'bin', executable), path.join(tools, 'go', 'bin', executable)]
    .find(file => fs.existsSync(file)) || executable;
  const directory = path.join(desktop, '.build', 'remote-desktop-turn', platform, arch);
  const name = goos === 'windows' ? 'remote-desktop-turn.exe' : 'remote-desktop-turn';
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.build-'));
  try {
    const output = path.join(temporary, name);
    execFileSync(go, ['build', '-mod=readonly', '-trimpath', '-o', output, '.'], {
      cwd: path.join(desktop, 'native', 'remote-desktop-turn'),
      env: { ...process.env, GOOS: goos, GOARCH: goarch, GOWORK: 'off', CGO_ENABLED: '0' },
      stdio: 'inherit',
    });
    const destination = path.join(directory, name);
    fs.renameSync(output, destination);
    return destination;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

module.exports = { buildRemoteDesktopTurn };
