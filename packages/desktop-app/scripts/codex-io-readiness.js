'use strict';
// Bounded release admission: the packaged native runtime must complete a PTY command.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
async function checkNativeIo(modulesRoot) {
  const platform = process.platform, arch = process.arch;
  const triples = { 'darwin:arm64': 'aarch64-apple-darwin', 'darwin:x64': 'x86_64-apple-darwin', 'win32:x64': 'x86_64-pc-windows-msvc', 'win32:arm64': 'aarch64-pc-windows-msvc', 'linux:x64': 'x86_64-unknown-linux-musl', 'linux:arm64': 'aarch64-unknown-linux-musl' };
  const triple = triples[`${platform}:${arch}`];
  if (!triple) throw new Error('Unsupported native I/O platform');
  const metadata = JSON.parse(fs.readFileSync(path.join(modulesRoot, '@openai', 'codex', 'package.json'), 'utf8'));
  if (metadata.name !== '@openai/codex' || !(metadata.version === '0.153.4' || (metadata.version === '0.159.2' && ((platform === 'darwin' && arch === 'arm64') || (platform === 'win32' && arch === 'x64'))))) throw new Error('Unreviewed packaged Codex version');
  const roots = [path.join(modulesRoot, '@openai', `codex-${platform}-${arch}`, 'vendor', triple), path.join(modulesRoot, '@openai', 'codex', 'vendor', triple)];
  const exe = platform === 'win32' ? 'codex.exe' : 'codex';
  const binary = roots.flatMap(root => ['bin', 'codex'].map(dir => path.join(root, dir, exe))).find(file => fs.existsSync(file) && fs.statSync(file).isFile());
  if (!binary) throw new Error('Packaged Codex executable missing');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-io-admission-'));
  fs.writeFileSync(path.join(temp, 'config.toml'), 'approval_policy="on-request"\nsandbox_mode="read-only"\ncli_auth_credentials_store="ephemeral"\n', { mode: 0o600 });
  const env = {};
  for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'COMSPEC', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  env.CODEX_HOME = temp;
  const child = spawn(binary, ['app-server', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32' });
  let buffer = '', seq = 0, output = '', pending = new Map();
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); send({ id, method, params }); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 65536) { child.kill(); return; }
    let split;
    while ((split = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      let message; try { message = JSON.parse(line); } catch { child.kill(); return; }
      if (message.method && message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'Admission grants no additional permissions' } });
      else if (pending.has(message.id)) { const entry = pending.get(message.id); pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); }
      else if (message.method === 'command/exec/outputDelta') output = (output + Buffer.from(message.params.deltaBase64 || '', 'base64').toString()).slice(-4096);
    }
  });
  child.stderr.on('data', () => {});
  const fail = error => { for (const entry of pending.values()) entry.reject(error); pending.clear(); };
  child.on('error', fail); child.on('exit', () => fail(new Error('Native admission runtime exited')));
  const deadline = setTimeout(() => { fail(new Error('Native I/O admission timed out')); child.kill(); }, 15000);
  try {
    await request('initialize', { clientInfo: { name: 'aglit_io_admission', version: '1' }, capabilities: { experimentalApi: true } }); send({ method: 'initialized', params: {} });
    const command = platform === 'win32' ? [process.execPath, '-e', 'process.stdout.write("AGLIT_NATIVE_IO_READY")'] : ['/usr/bin/printf', 'AGLIT_NATIVE_IO_READY'];
    const result = await request('command/exec', { command, cwd: temp, processId: 'aglit-admission', tty: true, sandboxPolicy: { type: 'readOnly' }, timeoutMs: 5000, outputBytesCap: 4096 });
    if (result.exitCode !== 0 || !(output + (result.stdout || '')).includes('AGLIT_NATIVE_IO_READY')) throw new Error('Native PTY output or clean exit missing');
    if (fs.existsSync(path.join(temp, 'auth.json'))) throw new Error('Admission unexpectedly wrote credentials');
  } finally {
    clearTimeout(deadline);
    if (child.exitCode === null) {
      if (platform !== 'win32') { try { process.kill(-child.pid, 'SIGTERM'); } catch {} } else child.kill();
      await new Promise(resolve => { if (child.exitCode !== null) return resolve(); const timeout = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000); child.once('exit', () => { clearTimeout(timeout); resolve(); }); });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
if (require.main === module) checkNativeIo(process.env.AGLIT_IO_CHECK_MODULES || process.argv[2]).then(() => process.stdout.write('AGLIT_NATIVE_IO_READY\n')).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { checkNativeIo };
