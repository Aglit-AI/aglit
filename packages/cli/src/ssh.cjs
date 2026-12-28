'use strict';
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

async function setupSsh(control, ui) {
  let status;
  try { status = await control('ssh-status'); }
  catch (error) {
    if (!/Unknown Computer Use command or field/.test(error.message)) throw error;
    ui.info('SSH setup requires an updated runtime.'); return;
  }
  if (!status.supported) {
    ui.info('SSH hosting is not supported on this platform yet.'); return status;
  }
  return status;
}

async function sshCommand(control, command, values, question, input, authentication, foreground = Boolean(question)) {
  if (command === 'list') return control('ssh-discover');
  if (['on','off'].includes(command)) throw Error('To allow incoming SSH, enable Remote Control on the target computer. An enrolled client can connect with Remote Control off.');
  if (command === 'status') return control('ssh-status');
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'darwin') throw Error('Aglit SSH connections require a macOS or Windows client.');
  const ssh = windows
    ? path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh';
  if (windows && !existsSync(ssh)) throw Error('Microsoft OpenSSH Client is missing. Ask your device administrator to make the Windows optional feature available.');
  const port = values['smb-port'];
  if (port !== undefined && (!/^[1-9][0-9]{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 ||
    values.command || input !== undefined)) throw Error('Use --smb-port with a local port from 1024 to 65535 and no SSH command');
  const share = values['smb-share'], user = values['smb-user'];
  if (share !== undefined || user !== undefined) {
    const validName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/.test(value);
    if (port === undefined || !validName(share) || !validName(user))
      throw Error('Mounting requires --smb-port PORT --smb-share NAME --smb-user USER');
  }
  const projectId = values['smb-project'];
  if (projectId !== undefined && (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(projectId) ||
      !port || share !== undefined || user !== undefined)) throw Error('Use --smb-project PROJECT_ID with --smb-port PORT');
  if (windows && (projectId !== undefined || share !== undefined))
    throw Error('SSH-based SMB mounting requires macOS. On Windows, use project Sync to mount a registered project.');
  const tty = process.stdin.isTTY && (!values.command || values.tty);
  const endpoint = {
    device_id: command,
    ...(projectId ? { project_id: projectId } : {}),
    ...(foreground ? { foreground: 'true' } : {}),
    ...(port !== undefined ? { purpose: 'smb3' } : values.command && !tty ? { purpose: 'exec' } : {}),
  };
  const connect = async auth => {
    try { return await control('ssh-connect', { ...endpoint, ...auth }); }
    catch (error) {
      // An older local Desktop validates the purpose before contacting a peer.
      if (endpoint.purpose !== 'exec' || error.message !== 'A registered SSH device and valid challenge are required') throw error;
      delete endpoint.purpose;
      return control('ssh-connect', { ...endpoint, ...auth });
    }
  };
  let connection = await connect(authentication);
  // A revoked viewer grant is replaced before the destination can issue a
  // challenge for the new client. Retry that admission once on an explicit open.
  if (connection.authentication_required && !connection.challenge_id && foreground && !authentication) {
    connection = await connect();
  }
  if (connection.authentication_required) {
    if (!question || !connection.challenge_id) throw Object.assign(Error(projectId ? 'Enter the Remote Access code in project Sync settings.' : 'Open SSH interactively to verify the destination computer.'), { challengeId: connection.challenge_id, consoleUrl: connection.console_url });
    const code = (await question('Remote Access security code shown on the target computer: ')).trim();
    if (!/^[0-9]{4,12}$/.test(code)) throw Error('Numeric security code required');
    connection = await connect({ challenge_id: connection.challenge_id, code });
  }
  if (connection.authentication_required || !/^[a-f0-9-]{36}$/.test(connection.tunnel_id ?? '')) throw Error('SSH authentication did not complete');
  // ProxyCommand is interpreted by the local OpenSSH shell. Quote fixed local
  // executable paths; no user command/device value is interpolated into it.
  const quote = value => windows ? '"' + value.replace(/%/g, '%%') + '"' : "'" + value.replace(/%/g, '%%').replace(/'/g, "'\\''") + "'";
  const proxy = [process.execPath, path.join(__dirname, 'ssh-proxy.cjs'), connection.tunnel_id].map(quote).join(' ');
  const configPath = value => '"' + (windows ? value.replace(/\\/g, '/') : value.replace(/\\/g, '\\\\')).replace(/%/g, '%%').replace(/"/g, '\\"') + '"';
  const args = ['-F',windows ? 'NUL' : '/dev/null','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
    '-o','UserKnownHostsFile='+configPath(connection.known_hosts_file),'-o',windows ? 'GlobalKnownHostsFile=none' : 'GlobalKnownHostsFile=/dev/null',
    '-o','IdentityAgent=none','-o','ForwardAgent=no',
    // The source closes a private stream after 30s without bytes, and the account
    // relay does not forward WebSocket pings. Encrypted OpenSSH keepalives are
    // ordinary stream bytes, so idle shells and SMB mounts stay live (Miki, 2026-11-29).
    '-o','ServerAliveInterval=10','-o',projectId ? 'ServerAliveCountMax=6' : 'ServerAliveCountMax=3',
    '-o','ProxyCommand='+proxy,'-i',connection.identity_file.replace(/%/g, '%%')];
  if (port !== undefined) {
    const projectMount = connection.project_mount;
    if (projectId && (!projectMount || projectMount.share !== projectId || !Number.isInteger(projectMount.port) ||
        projectMount.port < 1024 || projectMount.port > 65535)) {
      await control('ssh-close', { tunnel_id: connection.tunnel_id }).catch(() => undefined);
      throw Error('The enrolled computer did not start the project share');
    }
    args.push('-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:${projectId ? projectMount.port : 445}`);
  } else {
    args.push('-o', 'ClearAllForwardings=yes');
    if (tty) args.push('-t');
  }
  args.push(connection.username + '@' + connection.host);
  if (values.command) args.push(values.command);
  try {
    if (projectId) {
      const mount = connection.project_mount;
      return await require('./smb-project-mount.cjs').mountProject(args, port, mount.share, mount.user, mount.secret_file, values['smb-directory']);
    }
    if (share !== undefined) return await require('./smb-project-mount.cjs').mountProject(args, port, share, user);
    const child = spawn(ssh, args, { stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] });
    if (input !== undefined) {
      // The chat body stays out of the remote command and process arguments.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    const code = await new Promise((resolve,reject) => { child.once('error',reject);child.once('exit',(code,signal)=>resolve(code ?? (signal ? 130 : 1))); });
    process.exitCode = code;
    return { closed: true, exit_code: code };
  } finally { await control('ssh-close', { tunnel_id: connection.tunnel_id }).catch(() => undefined); }
}
module.exports = { setupSsh, sshCommand };
