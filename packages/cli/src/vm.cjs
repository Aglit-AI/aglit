'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');

const vmId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const options = {
  list: ['json'],
  status: ['json'],
  init: ['json', 'new', 'name', 'disk-gb', 'account', 'anywhere-access'],
  resize: ['json', 'disk-gb', 'restart'],
  start: ['json'],
  stop: ['json'],
  view: ['json'],
  ssh: ['command', 'tty'],
};

function parseVm(arguments_, values) {
  const [first, second, ...extra] = arguments_;
  const initById = vmId.test(first) && second === 'init';
  const create = first === 'create';
  if (create && (!values.name?.trim() || second !== undefined)) throw Error('Use aglit vm create --name NAME.');
  const action = initById || create ? 'init' : first;
  const id = initById ? first : second;
  if (!Object.hasOwn(options, action) || extra.length || (id !== undefined && !vmId.test(id)) ||
      (action === 'list' && id !== undefined) || (action === 'init' && id !== undefined && !initById) ||
      (id && (values.new || values.name !== undefined || (action !== 'resize' && values['disk-gb'] !== undefined))) || (values.new && !values.name) ||
      Object.keys(values).some(key => key !== 'environment' && key !== 'os' && !options[action].includes(key)))
    throw Error('See aglit vm --help for create, init, list, status, resize, start, stop, view and ssh.');
  const diskGB = values['disk-gb'];
  if (action === 'resize' && (!id || diskGB === undefined || !values.restart))
    throw Error('Save work in the running Mac VM first. Use aglit vm resize VM_ID --disk-gb GB --restart to allow two guest restarts.');
  if (diskGB !== undefined && (!/^[1-9][0-9]{1,3}$/.test(diskGB) || Number(diskGB) < 64 || Number(diskGB) > 1024))
    throw Error('Choose a VM disk size from 64 to 1024 GB.');
  if (values.account !== undefined && (values.account.length > 254 || !/^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/.test(values.account)))
    throw Error('An individual account email address is required for --account.');
  if (values.command !== undefined && (!values.command.trim() || values.command.includes('\0')))
    throw Error('Provide a guest command for --command.');
  return {
    action,
    fields: {
      ...(id ? { id } : {}),
      ...(values.name !== undefined ? { name: values.name } : {}),
      ...(create || values.new ? { create: 'true' } : {}),
      ...(diskGB !== undefined ? { disk_gb: diskGB } : {}),
      ...(action === 'resize' ? { restart: 'true' } : {}),
    },
  };
}

async function requestFromVmOwner(installation, configFile, action, fields) {
  // Only a missing or stopped socket permits a launch. A live owner can
  // reject the command without starting a second runtime or replaying it.
  const stopped = error => ['ENOENT', 'ECONNREFUSED'].includes(error?.code);
  try { return await control(configFile, action, fields); }
  catch (error) {
    if (/Unknown Computer Use command or field/.test(error.message))
      throw Error('Update Aglit Desktop to a build with native VM commands, then retry.');
    if (!stopped(error)) throw error;
  }
  installation.start();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await delay(1000);
    try { return await control(configFile, action, fields); }
    catch (error) {
      if (!stopped(error) && !/VM management requires the local Desktop runtime/.test(error.message)) throw error;
    }
  }
  throw Error('The local Desktop VM owner could not be reached. Check Aglit status before retrying.');
}

async function ssh(connection, command, tty) {
  if (tty && !process.stdin.isTTY) throw Error('Run aglit vm ssh --tty from an interactive terminal.');
  const { executable, args } = connection ?? {};
  if (typeof executable !== 'string' || !path.isAbsolute(executable) ||
      !['ssh', 'ssh.exe'].includes(path.basename(executable).toLowerCase()) ||
      !Array.isArray(args) || args.length < 2 || args.length > 64 ||
      args.some(argument => typeof argument !== 'string' || argument.length > 4096 || /[\0\r\n]/.test(argument)) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[0-9.]+$/.test(args.at(-1)))
    throw Error('Desktop returned an invalid native SSH connection.');
  // Windows ssh.exe never reports the end of input that arrives on a pipe, and the guest's sshd keeps
  // a finished command's session open until the client does. The command printed its output and then
  // never returned, from a terminal, a script or an agent. A command run without a terminal therefore
  // gets no input on Windows unless it is redirected from a file, which ssh.exe does end.
  let input = 'inherit';
  if (process.platform === 'win32' && command !== undefined && !tty) {
    let file = false;
    try { file = require('node:fs').fstatSync(0).isFile(); } catch { /* closed or unreadable: no input */ }
    if (!file) input = 'ignore';
  }
  const child = spawn(executable, [...args.slice(0, -1), ...(tty ? ['-t'] : []), '--', args.at(-1), ...(command === undefined ? [] : [command])],
    { stdio: [input, 'inherit', 'inherit'], shell: false });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (exit, signal) => resolve(exit ?? (signal === 'SIGINT' ? 130 : 1)));
  });
  process.exitCode = code;
}

const CODE_PROMPT_MS = 10 * 60_000;

// The prompt ends at its deadline, or as soon as the host Desktop or the VM
// stops (an update quit saves the VM), instead of waiting on a dead session.
function readCode(email, lifecycle) {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw Error(`Run aglit vm init --account ${email} from an interactive terminal on this host to enter the sign-in code.`);
  const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve, reject) => {
    let done = false, checking = false;
    const finish = (error, value) => {
      if (done) return;
      done = true; clearTimeout(timer); clearInterval(poll); rl.close();
      if (error) { process.stderr.write('\n'); reject(error); } else resolve(value);
    };
    const timer = setTimeout(() => finish(Error('No sign-in code was entered within 10 minutes. Rerun aglit vm init to get a new code.')), CODE_PROMPT_MS);
    const poll = setInterval(() => {
      if (checking) return;
      checking = true;
      lifecycle().then(reason => { if (reason) finish(Error(reason)); }, () => {}).finally(() => { checking = false; });
    }, 5000);
    rl.once('close', () => finish(Error('Sign-in code entry was closed. Rerun aglit vm init to get a new code.')));
    rl.question(`Enter the 6-digit Aglit sign-in code sent to ${email}: `, answer => finish(null, answer.trim()));
  });
}

// The host finishes the guest's account, Anywhere Access and browser checks
// through its VM custody, so nobody needs to work inside the VM.
async function setupGuestAccount(configFile, id, values, log) {
  const owner = await control(configFile, 'status').catch(() => null);
  // A reason when the Desktop that owns this VM stopped or restarted, or the VM left running.
  const lifecycle = async () => {
    const current = await control(configFile, 'status').catch(() => null);
    if (current?.running !== true || owner?.pid && current.pid !== owner.pid)
      return `Setup lost its original Desktop controller. Check aglit vm status ${id} before resuming setup.`;
    const listed = await control(configFile, 'vm-list').catch(() => null);
    if (!Array.isArray(listed?.computers))
      return `Desktop could not confirm the VM registration. Check aglit vm status ${id} before resuming setup.`;
    const computer = listed.computers.find(entry => entry.id === id);
    if (!computer) return 'The VM is no longer registered to this Desktop. Run aglit vm list.';
    if (computer.state?.status === 'running') return null;
    // A live guest can remain listed as starting. Confirm its state with the original owner.
    const observed = await control(configFile, 'vm-status', { id }).catch(() => null);
    if (observed?.id === id && observed.state === 'running') return null;
    if (observed?.id === id && ['stopped', 'setup-stopped'].includes(observed.state))
      return `The VM is stopped. Rerun aglit vm ${id} init.`;
    return `Desktop lists the VM as ${computer.state?.status ?? 'unknown'} and could not confirm it is ready. Check aglit vm status ${id} before resuming setup.`;
  };
  const guest = async (guestAction, fields = {}) => {
    const result = await control(configFile, 'vm-guest', { id, guest_action: guestAction, ...fields }).catch(async error => {
      if (/Unknown Computer Use command or field/.test(error.message))
        throw Object.assign(Error('Update Aglit Desktop on this host to set up the VM account from here.'), { unavailable: true });
      const reason = await lifecycle().catch(() => null);
      throw reason ? Error(reason) : error;
    });
    if (result?.ok === false) throw Object.assign(Error(result.reason), { unavailable: result.code === 'not-available' });
    return result.guest;
  };
  let state = await guest('status');
  if (values.account && state.email && state.email.toLowerCase() !== values.account.toLowerCase())
    throw Error(`The VM is signed in as ${state.email}, not ${values.account}. Its account was kept; sign it out in the VM to change it.`);
  if (!state.email) {
    if (!values.account) throw Error('The VM is not signed in to Aglit. Rerun with --account EMAIL to sign it in from this host.');
    await guest('login', { email: values.account });
    log(`Sent an Aglit sign-in code to ${values.account}.`);
    for (let attempt = 1; !state.email; attempt++) {
      const code = await readCode(values.account, lifecycle);
      if (!/^\d{6}$/.test(code)) { if (attempt >= 3) throw Error('Sign-in code required. Rerun aglit vm init to get a new code.'); continue; }
      try { await guest('login', { email: values.account, code }); state = await guest('status'); }
      catch (error) {
        if (attempt >= 3) throw Error(error.message.replace(/\.$/, '') + '. Rerun aglit vm init to get a new code.');
        log(error.message.replace(/\.$/, '') + '. Check the code and try again.');
      }
    }
    log(`Signed the VM in as ${state.email}.`);
  }
  // Aglit always runs with Anywhere Access; the host's custody enables it for its own VM.
  if (state.enabled !== true) {
    state = await guest('enable-access');
    log('Enabled Anywhere Access in the VM from this host.');
  }
  const deadline = Date.now() + 90_000;
  while (state.connected !== true && Date.now() < deadline) {
    await delay(2000);
    const reason = await lifecycle();
    if (reason) throw Error(reason);
    state = await guest('status');
  }
  const browser = await guest('browser-status').catch(error => {
    if (process.platform === 'darwin') error.controlsIncomplete = true;
    throw error;
  });
  const granted = state.permissions?.supported === true
    ? state.permissions.screenRecording === 'granted' && state.permissions.accessibility === 'granted'
    : process.platform !== 'darwin';
  if ((!granted || browser?.connected !== true) && (process.platform === 'darwin' || values['anywhere-access'])) {
    const reason = !granted ? 'Desktop control permissions are unconfirmed.' : 'The Chrome extension is disconnected.';
    throw Object.assign(Error(`Guest setup is incomplete. ${reason} Run aglit vm ${id} init on this host to repair it.`), { controlsIncomplete: true });
  }
  if (values['anywhere-access'] && !(state.enabled && state.connected && state.deviceId))
    throw Error(`Anywhere Access is unconfirmed. Run aglit vm ${id} init on this host to recheck.`);
  return { email: state.email, deviceId: state.deviceId ?? null, anywhereAccess: state.enabled === true ? (state.connected === true ? 'connected' : 'connecting') : 'off',
    teamId: state.teamId ?? null, permissions: granted ? 'granted' : 'missing', browserExtension: browser.connected === true ? 'connected' : 'not-connected' };
}

const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
const guestOptions = appleSilicon ? [
  { value: 'macos', label: 'macOS VM', hint: 'Managed by Aglit Desktop' },
  { value: 'linux', label: 'Linux VM', hint: 'Debian 13 · local preview · requires QEMU' },
] : process.platform === 'win32' && process.arch === 'x64' ? [
  { value: 'windows', label: 'Windows VM', hint: 'Managed by Aglit Desktop' },
] : [];

async function linuxVm(profile, action, fields, values) {
  if (values.account || values['anywhere-access'] || fields.disk_gb)
    throw Error('The Linux preview uses a 12 GiB disk and local SSH. Remove --account, --anywhere-access and --disk-gb.');
  if (values.tty && !process.stdin.isTTY) throw Error('Run aglit vm ssh --tty from an interactive terminal.');
  const args = [path.join(__dirname, 'linux-vm.py'), '--profile', profile];
  if (fields.id) args.push('--id', fields.id);
  if (fields.name !== undefined) args.push('--label=' + fields.name.trim());
  if (values.tty) args.push('--tty');
  args.push(action);
  if (values.command !== undefined) args.push(values.command);
  const child = spawn('python3', args, { stdio: ['inherit', action === 'ssh' ? 'inherit' : 'pipe', 'inherit'] });
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', error => reject(error.code === 'ENOENT' ? Error('Install Python 3 to run Linux VMs.') : error));
    child.once('close', (exit, signal) => resolve(exit ?? (signal === 'SIGINT' ? 130 : 1)));
  });
  if (action === 'ssh' || code !== 0) {
    process.exitCode = code;
    return;
  }
  return JSON.parse(output);
}

function printList(result, json) {
  if (!Array.isArray(result?.computers)) throw Error('Invalid VM list.');
  if (json) return process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  for (const { id, name, state, setupStage, os, environment, hostName, hostEnvironment, managedBy, discoveryOnly, sshAlias } of result.computers)
    process.stdout.write(id + '\t' + name + '\t' + state.status + (setupStage ? '\t' + setupStage : '') + (os === 'linux' ? '\tLinux' : '') +
      (hostName ? '\t' + environment + ' guest on ' + hostName + ' (' + hostEnvironment + ' Desktop)' +
        (discoveryOnly ? ' · managed by ' + managedBy + ', discovery only' : '') +
        (sshAlias ? ' · SSH alias ' + sshAlias : '') : '') + '\n');
  if (!result.computers.length) process.stdout.write('No VMs found. Run aglit vm init to create one.\n');
}

async function guestHost(target, installation) {
  if (!target) throw Error('Choose the guest host with --device NAME_OR_ID from aglit ssh list.');
  if (target.startsWith('ssh://')) {
    if (!/^ssh:\/\/[a-zA-Z0-9_][\w.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target))
      throw Error('Use ssh://USER@HOST for an already trusted SSH host.');
    return { direct: true, name: target.slice('ssh://'.length) };
  }
  installation.readInstallation();
  const config = path.join(installation.profile, 'ipc', 'sdk-ipc.json');
  const invoke = (action, fields) => control(config, action, fields);
  const { devices = [] } = await invoke('ssh-discover');
  const byId = devices.find(row => row.device_id === target);
  const matches = byId ? [byId] : devices.filter(row => row.name?.toLowerCase() === target.toLowerCase());
  if (matches.length !== 1) throw Error('Choose a unique host for ' + target + ' using the device ID from aglit ssh list.');
  const [{ device_id, name }] = matches;
  return { invoke, device_id, name: name || device_id };
}

// The host owns the guest key. Pass the guest command as one argument through its login shell.
async function remoteGuest(id, values, installation, interactive) {
  if (values.os !== undefined) throw Error('Choose a remote VM by ID or demo, without --os.');
  const { name, direct, invoke, device_id } = await guestHost(values.device?.trim(), installation);
  const tty = values.tty || (!values.command && process.stdin.isTTY);
  if (tty && !process.stdin.isTTY) throw Error('Run aglit vm ssh --tty from an interactive terminal.');
  const cli = installation.environment.name === 'production' ? 'aglit' : 'aglit-' + installation.environment.name;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  let command;
  if (id === 'demo') {
    command = 'exec /usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ConnectTimeout=10 ' +
      (tty ? '-t ' : '-T ') + '-F "$HOME/.aglit-ai/demo-simulator/android-demo-guest.sshconfig" aglit-demo-guest';
    if (values.command) command += ' ' + quote('export PATH="$HOME/.local/bin:$PATH"; ' + values.command);
  } else {
    command = 'export PATH="$HOME/.local/bin:$PATH"; exec ' + cli + ' vm ssh ' + id + (tty ? ' --tty' : '');
    if (values.command) command += ' --command=' + quote(values.command);
  }
  const hint = 'Guest ' + id + ' requires host ' + name + '. Check the running VM and guest SSH access on ' + name + '.';
  try {
    // Explicit OS trust only. Never switch transports on an admission or connection failure.
    if (direct) {
      const executable = process.platform === 'win32'
        ? path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
        : '/usr/bin/ssh';
      const child = spawn(executable, ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10',
        tty ? '-t' : '-T', '--', name, command], { stdio: 'inherit' });
      process.exitCode = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve(code ?? (signal ? 130 : 1)));
      });
      if (process.exitCode === 255) process.stderr.write(hint + '\n');
      return;
    }
    const question = interactive ? (await require('./ui.cjs').createUi(true)).projectAccessCode : undefined;
    const { sshCommand } = require('./ssh.cjs');
    const result = await sshCommand(invoke, device_id, { command, tty }, question);
    if (result.exit_code === 255) process.stderr.write(hint +
      ' If the guest requires a standard SSH session, use --device ssh://USER@HOST with an already trusted account on ' + name + '.\n');
  } catch (error) {
    error.message = hint + ' ' + error.message;
    throw error;
  }
}

// Progress uses short, read-only requests to the same local owner. Never
// resubmit setup, start a new owner or guess between similarly named VMs.
function showSetupProgress(configFile, fields, cli) {
  let id = fields.id, last, finished = false;
  const report = async () => {
    try {
      if (!id) {
        const { computers } = await control(configFile, 'vm-list', {}, undefined, 5000);
        const matches = computers.filter(vm => !vm.discoveryOnly && vm.managedBy === 'Desktop' &&
          (!fields.name || vm.name === fields.name));
        if (matches.length === 1 && vmId.test(matches[0].id)) id = matches[0].id;
      }
      if (finished) return;
      const status = id && await control(configFile, 'vm-status', { id }, undefined, 5000);
      if (finished || !status?.setupStage || status.id !== id) return;
      if (last !== status.setupStage) {
        process.stderr.write(cli + ' vm status ' + id + ' — ' + status.setupStage + '.\n');
        last = status.setupStage;
      }
      timer = setTimeout(report, 15000);
    } catch { /* The original init reply remains authoritative. */ }
    finally {
      if (!finished && !last) process.stderr.write('Check Desktop on this host for prompts. In a second terminal, run ' +
        (id ? cli + ' vm status ' + id : cli + ' vm list, then ' + cli + ' vm status VM_ID') + '. Keep setup open.\n');
    }
  };
  let timer = setTimeout(report, 10000);
  return () => { finished = true; clearTimeout(timer); };
}

async function runVm(arguments_, values, installation, interactive) {
  if (arguments_[0] === 'ssh' && (values.device !== undefined || arguments_[1] === 'demo')) {
    const { device, ...options } = values;
    const id = arguments_[1];
    if (!id) throw Error('Specify a VM ID or demo with --device NAME_OR_ID.');
    parseVm(id === 'demo' ? ['ssh', ...arguments_.slice(2)] : arguments_, options);
    return remoteGuest(id, values, installation, interactive);
  }
  const { action, fields } = parseVm(arguments_, values);
  let os = values.os?.toLowerCase();
  if (os === 'mac') os = 'macos';
  if (os !== undefined && !guestOptions.some(option => option.value === os))
    throw Error('Unsupported guest OS on this host. Linux and macOS require Apple silicon. Windows requires Windows 11 x64.');
  if (interactive && action === 'init' && !fields.id && os === undefined && guestOptions.length > 1 &&
      !values.account && !values['anywhere-access'] && !fields.disk_gb) {
    const ui = await require('./ui.cjs').createUi(true);
    os = await ui.setupTarget(guestOptions, false);
    ui.finish('Setting up the virtual machine');
  }
  const profile = createHash('sha256').update(installation.profile).digest('hex').slice(0, 32);
  const directory = path.join(homedir(), '.aglit-ai', 'linux-preview', 'profile-' + profile);
  const installed = fs.existsSync(path.join(installation.root, 'installation.json'));
  const hasLinux = appleSilicon && fs.existsSync(directory) && fs.readdirSync(directory).some(name => vmId.test(name));
  const linuxId = fields.id && hasLinux && fs.existsSync(path.join(directory, fields.id));
  if (action === 'resize' && (!appleSilicon || linuxId || (os && os !== 'macos')))
    throw Error('Resize is available only for Desktop-managed macOS VMs on Apple silicon.');
  if (linuxId && os && os !== 'linux') throw Error('This ID belongs to a Linux VM.');
  if (os === 'linux' || linuxId || (!installed && hasLinux && !os && !fields.id && action !== 'init')) {
    const result = await linuxVm(profile, action, fields, values);
    if (!result) return;
    if (action === 'list') return printList(result, values.json);
    if (values.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else if (action === 'view') process.stdout.write('Opened the console for ' + result.name + '.\n');
    else process.stdout.write(result.name + ' (' + result.id + ') is ' + (result.state ?? result.status) + '.\n');
    return;
  }
  if (!installed) throw Error('Install Aglit Desktop on this computer before using native VMs.');
  if (hasLinux && !os && !fields.id && !['init', 'list'].includes(action))
    throw Error('Choose a VM by ID from aglit vm list, or specify --os.');
  installation.readInstallation();
  const cli = installation.environment.name === 'production' ? 'aglit' : 'aglit-' + installation.environment.name;
  const configFile = path.join(installation.profile, 'ipc', 'sdk-ipc.json');
  if (action === 'status' || action === 'resize') {
    // A resize must reach the running owner once. Never start or retry it here.
    const status = await control(configFile, 'vm-' + action, fields).catch(error => {
      if (/Unknown Computer Use command or field/.test(error.message)) throw Error('Update the host Desktop to use vm ' + action + '.');
      if (['ENOENT','ECONNREFUSED'].includes(error.code)) throw Error('Open the owning Desktop on this host to use vm ' + action + '.');
      throw error;
    });
    if (status?.ok === false) throw Error(status.reason);
    if (values.json) process.stdout.write(JSON.stringify(status, null, 2) + '\n');
    else {
      process.stdout.write(status.name + ' (' + status.id + ') is ' + status.state + ' (catalog: ' + status.catalogState + ').\n');
      if (status.setupStage) process.stdout.write('Current step: ' + status.setupStage + '.\n');
      else if (status.catalogState === 'setting-up' && status.state === 'unallocated')
        process.stdout.write('The host has a VM record but no allocated guest yet. Check Desktop on this host for setup prompts before retrying.\n');
      if (status.guest?.deviceId) process.stdout.write('Enrolled guest device ID: ' + status.guest.deviceId + '\n');
      if (status.disk) process.stdout.write('Virtual disk: ' + status.disk.diskGB + ' GB' +
        (status.disk.pendingDiskGB ? ' (' + status.disk.pendingDiskGB + ' GB pending)' : '') + '.\n');
      if (status.reason) process.stdout.write(status.reason + '\n');
      if (status.guest) process.stdout.write((status.guest.reason ?? ('Guest reports Anywhere Access ' +
        (status.guest.connected === true ? 'connected' : status.guest.connected === false ? 'disconnected' : 'unknown') + '.')) + '\n');
    }
    return;
  }
  // A targeted connection verifies native custody itself. Listing every VM first
  // can time out on an unrelated engine before the connection is even requested.
  const connectById = fields.id && (action === 'ssh' || action === 'view');
  let result;
  if (action === 'list') {
    try {
      result = await requestFromVmOwner(installation, configFile, 'vm-list', fields);
    } catch (error) {
      // A source Desktop can have a live IPC socket without a native VM owner.
      if (!hasLinux || os || !/VM management requires the local Desktop runtime with native VM support/.test(error.message))
        throw error;
      process.stderr.write('Native VM management is unavailable. Showing Linux VMs only.\n');
      result = { computers: [], nativeUnavailable: true };
    }
  } else if (connectById) {
    result = await requestFromVmOwner(installation, configFile, 'vm-' + action, fields);
  } else {
    await requestFromVmOwner(installation, configFile, 'vm-list');
    const stopProgress = action === 'init' && !values.json && process.platform === 'win32'
      ? showSetupProgress(configFile, fields, cli) : undefined;
    try { result = await control(configFile, 'vm-' + action, fields); }
    finally { stopProgress?.(); }
  }
  if (result?.ok === false) {
    const resume = action === 'init' && vmId.test(result.id) && result.resumeSetup === true;
    throw Error(result.reason + (resume ? ' Resume with ' + cli + ' vm ' + result.id + ' init.'
      : result.id ? ' VM ID ' + result.id + '.' : ''));
  }
  if (action === 'ssh') {
    await ssh(result?.value, values.command, values.tty);
    return;
  }
  if (action === 'init' && result?.status === 'running') {
    const requested = Boolean(values.account || values['anywhere-access']);
    const log = message => process.stderr.write(message + '\n');
    try { result.guest = await setupGuestAccount(configFile, result.id, values, log); }
    catch (error) {
      // Without --account or --anywhere-access the VM itself is ready; report
      // the unfinished account step and its next command instead of failing.
      if (error.controlsIncomplete) throw error;
      if (requested) throw Error(error.message + ' VM ID ' + result.id + '.');
      result.guest = error.unavailable ? null : { email: null, anywhereAccess: 'unknown', reason: error.message,
        nextAction: `aglit vm ${result.id} init --account EMAIL --anywhere-access` };
    }
  }
  if (action === 'list') {
    if (hasLinux && !os) {
      const linux = await linuxVm(profile, 'list', {}, {});
      if (!linux) return;
      if (!Array.isArray(result?.computers)) throw Error('Desktop returned an invalid VM list.');
      result.computers.push(...linux.computers);
    }
    return printList(result, values.json);
  }
  if (values.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (action === 'view') process.stdout.write('Opened the console for ' + result.name + '.\n');
  else {
    process.stdout.write(result.name + ' (' + result.id + ') is ' + result.status + '.\n');
    if (result.guest) process.stdout.write(result.guest.email
      ? `Signed in as ${result.guest.email}. Anywhere Access: ${result.guest.anywhereAccess}. Permissions: ${result.guest.permissions}. Chrome extension: ${result.guest.browserExtension}.\n`
      : `${result.guest.reason} Run ${result.guest.nextAction} to finish setup from this host.\n`);
  }
}

module.exports = { runVm, guestOptions };
