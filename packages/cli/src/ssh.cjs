'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

async function setupSsh(control, ui, requested) {
  let status;
  try { status = await control('ssh-status'); }
  catch (error) {
    if (!/Unknown Computer Use command or field/.test(error.message)) throw error;
    if (requested !== undefined) throw Error('Update the Aglit runtime before configuring SSH.');
    ui.info('SSH setup requires an updated runtime.'); return;
  }
  if (!status.supported) {
    if (requested === 'on') throw Error('Private SSH hosting is currently qualified on macOS only.');
    ui.info('SSH hosting is not supported on this platform yet.'); return status;
  }
  const enabled = requested === undefined ? ui.interactive ? await ui.ssh(status.enabled) : status.enabled : requested === 'on';
  if (enabled !== status.enabled) status = await control('ssh-configure', { enabled: String(enabled) });
  return status;
}

async function sshCommand(control, command, values, question) {
  if (command === 'list') return control('ssh-discover');
  if (['on','off','status'].includes(command)) return control(command === 'status' ? 'ssh-status' : 'ssh-configure',
    command === 'status' ? {} : { enabled: String(command === 'on') });
  if (process.platform !== 'darwin') throw Error('Private SSH connections are currently qualified on macOS only.');
  let connection = await control('ssh-connect', { device_id: command, identity_fingerprint: values.fingerprint });
  if (connection.authentication_required) {
    if (!question || !connection.challenge_id) throw Error('Remote Access security code required. Connect interactively to complete authentication.');
    const code = (await question('Remote Access security code shown on the target computer: ')).trim();
    if (!/^[0-9]{4,12}$/.test(code)) throw Error('Numeric security code required');
    connection = await control('ssh-connect', { device_id: command, identity_fingerprint: values.fingerprint, challenge_id: connection.challenge_id, code });
  }
  if (connection.authentication_required || !/^[a-f0-9-]{36}$/.test(connection.tunnel_id ?? '')) throw Error('SSH authentication did not complete');
  // ProxyCommand is interpreted by the local OpenSSH shell. Quote fixed local
  // executable paths; no user command/device value is interpolated into it.
  const quote = value => "'" + value.replace(/%/g, '%%').replace(/'/g, "'\\''") + "'";
  const proxy = [process.execPath, path.join(__dirname, 'ssh-proxy.cjs'), connection.tunnel_id].map(quote).join(' ');
  const configPath = value => '"' + value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const args = ['-F','/dev/null','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
    '-o','UserKnownHostsFile='+configPath(connection.known_hosts_file),'-o','GlobalKnownHostsFile=/dev/null',
    '-o','IdentityAgent=none','-o','ForwardAgent=no','-o','ClearAllForwardings=yes',
    '-o','ProxyCommand='+proxy,'-i',connection.identity_file.replace(/%/g, '%%')];
  if (process.stdin.isTTY && !values.command) args.push('-t');
  args.push(connection.username + '@' + connection.host);
  if (values.command) args.push(values.command);
  try {
    const child = spawn('/usr/bin/ssh', args, { stdio: 'inherit' });
    const code = await new Promise((resolve,reject) => { child.once('error',reject);child.once('exit',(code,signal)=>resolve(code ?? (signal ? 130 : 1))); });
    process.exitCode = code;
    return { closed: true, exit_code: code };
  } finally { await control('ssh-close', { tunnel_id: connection.tunnel_id }).catch(() => undefined); }
}
module.exports = { setupSsh, sshCommand };
