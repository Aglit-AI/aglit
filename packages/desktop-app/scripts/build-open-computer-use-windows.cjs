'use strict';

// Builds Aglit's fork of the Open Computer Use Windows runtime from
// native/open-computer-use-windows. The build is reproducible: the same source
// and Go toolchain give the same bytes on any computer, so the result must
// match the hash pinned in open-computer-use-release.json.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pin = require('./utils/open-computer-use-release.json').windowsBuild;

const desktop = path.resolve(__dirname, '..');
const goArch = arch => ({ arm64: 'arm64', x64: 'amd64' })[arch];
const builtPath = arch => path.join(desktop, '.build', 'open-computer-use-windows', arch, 'open-computer-use.exe');
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function buildOpenComputerUseWindows(arch, options = {}) {
  const goarch = goArch(arch);
  if (!goarch) throw new Error(`Unsupported Open Computer Use Windows target: ${arch}`);
  const destination = builtPath(arch);
  if (!options.print && fs.existsSync(destination) && sha256(destination) === pin.files[goarch]) return destination;

  const executable = process.platform === 'win32' ? 'go.exe' : 'go';
  const tools = path.join(os.homedir(), '.aglit-ai', 'toolchains', pin.go);
  const go = [path.join(tools, 'bin', executable), path.join(tools, 'go', 'bin', executable)]
    .find(file => fs.existsSync(file)) || executable;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  // Go has not run inside the Windows pipeline before. Give it its own cache
  // folders so the build does not depend on the build account's profile.
  const goHome = path.join(desktop, '.build', 'open-computer-use-windows', '.go');
  fs.mkdirSync(goHome, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), '.build-'));
  try {
    const output = path.join(temporary, 'open-computer-use.exe');
    execFileSync(go, ['build', '-mod=readonly', '-trimpath', '-buildvcs=false',
      '-ldflags', `-s -w -X main.version=${pin.version}`, '-o', output, '.'], {
      cwd: path.join(desktop, 'native', 'open-computer-use-windows'),
      env: { ...process.env, GOOS: 'windows', GOARCH: goarch, GOWORK: 'off', CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOFLAGS: '',
        GOCACHE: path.join(goHome, 'cache'), GOPATH: path.join(goHome, 'path'), GOPROXY: 'off', GOTELEMETRY: 'off' },
      stdio: 'inherit',
    });
    const actual = sha256(output);
    if (options.print) return actual;
    if (actual !== pin.files[goarch]) {
      throw new Error(`Open Computer Use Windows build (${goarch}) is ${actual}, expected ${pin.files[goarch]}. ` +
        `Build with the ${pin.go} toolchain, or update windowsBuild in open-computer-use-release.json after a source change.`);
    }
    fs.rmSync(destination, { force: true });
    fs.renameSync(output, destination);
    return destination;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

module.exports = { buildOpenComputerUseWindows, builtPath };

if (require.main === module) {
  const print = process.argv.includes('--print');
  const arches = process.argv.slice(2).filter(value => !value.startsWith('--'));
  for (const arch of arches.length ? arches : (print ? ['x64', 'arm64'] : [process.arch])) {
    console.log(`${goArch(arch)} ${buildOpenComputerUseWindows(arch, { print })}`);
  }
}
