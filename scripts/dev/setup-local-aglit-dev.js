#!/usr/bin/env node
'use strict';

/**
 * One-time local machine setup for https://console.aglit.app/ local development (`agile.dev` is not an Aglit hostname).
 *
 * This script:
 *   1. Installs mkcert (and nss) via Homebrew when needed
 *   2. Trusts the local CA
 *   3. Generates wildcard certs for aglit.test / localhost
 *   4. Adds /etc/hosts overrides for this device
 *   5. Configures dnsmasq + /etc/resolver/aglit.test so *.aglit.test resolves to 127.0.0.1
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { X509Certificate, createPrivateKey } = require('crypto');
const { isIP } = require('net');
const { CERT_DIR, CERT_FILE, KEY_FILE, LOCAL_DEV_TLS_HOSTS } = require('./local-aglit-dev-certs');

const HOSTS_MARKER_BEGIN = '# BEGIN aglit.test local-dev';
const HOSTS_MARKER_END = '# END aglit.test local-dev';
const HOSTS_NAMES = [
  'aglit.test',
  'console.aglit.test',
  'www.aglit.test',
  'aglit.app',
  'console.aglit.app',
  'www.aglit.app',
  'app.localhost',
  // aglit.dev is registered outside this Cloudflare account. Keep it on loopback.
  'aglit.dev',
  'console.aglit.dev',
  'www.aglit.dev',
];
const LOCAL_DNS_BIND_ADDRESS = '10.0.0.1';
const DNSMASQ_CONF_SNIPPET = [
  '# aglit.test local-dev wildcard',
  `listen-address=${LOCAL_DNS_BIND_ADDRESS}`,
  'bind-interfaces',
  'address=/aglit.test/127.0.0.1',
  'address=/aglit.app/127.0.0.1',
  'address=/aglit.dev/127.0.0.1',
  '',
].join('\n');
const RESOLVER_CONTENTS = [`nameserver ${LOCAL_DNS_BIND_ADDRESS}`, 'port 53', ''].join('\n');
const LOOPBACK_ALIAS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.aglit.local-dev-loopback</string>
  <key>ProgramArguments</key>
  <array>
    <string>/sbin/ifconfig</string>
    <string>lo0</string>
    <string>alias</string>
    <string>${LOCAL_DNS_BIND_ADDRESS}</string>
    <string>netmask</string>
    <string>255.255.255.255</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  return result;
}

function mustRun(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim();
    throw new Error(`Command failed (${command} ${args.join(' ')})${detail ? `:\n${detail}` : ''}`);
  }
  return result;
}

function commandExists(command) {
  const result = run(process.platform === 'win32' ? 'where' : 'which', [command]);
  return result.status === 0;
}

function brewPrefix() {
  const result = run('brew', ['--prefix']);
  if (result.status === 0) {
    return String(result.stdout || '').trim() || '/opt/homebrew';
  }
  return fs.existsSync('/opt/homebrew') ? '/opt/homebrew' : '/usr/local';
}

function ensureBrewPackage(name) {
  const listed = run('brew', ['list', '--formula', name]);
  if (listed.status === 0) {
    console.log(`✓ Homebrew package already installed: ${name}`);
    return;
  }
  console.log(`Installing ${name} with Homebrew...`);
  mustRun('brew', ['install', name], { stdio: 'inherit' });
}

function writeAtomic(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents, { encoding: 'utf8' });
}

function buildHostsBlock() {
  const lines = [HOSTS_MARKER_BEGIN];
  for (const name of HOSTS_NAMES) {
    lines.push(`127.0.0.1 ${name}`);
  }
  lines.push(HOSTS_MARKER_END);
  return `${lines.join('\n')}\n`;
}

function upsertMarkedBlock(source, beginMarker, endMarker, block) {
  const begin = source.indexOf(beginMarker);
  const end = source.indexOf(endMarker);
  if (
    (begin >= 0 || end >= 0) &&
    (begin < 0 ||
      end <= begin ||
      source.indexOf(beginMarker, begin + 1) >= 0 ||
      source.indexOf(endMarker, end + 1) >= 0)
  ) {
    throw new Error(
      'Malformed or duplicate local-dev hosts markers; repair the managed block before rerunning setup.'
    );
  }
  if (begin >= 0 && end > begin) {
    const afterEnd = source.indexOf('\n', end);
    const replaceUntil = afterEnd >= 0 ? afterEnd + 1 : source.length;
    return `${source.slice(0, begin)}${block}${source.slice(replaceUntil)}`;
  }
  const trimmed = source.replace(/\s*$/, '');
  return `${trimmed}\n\n${block}`;
}

function sudoWriteFile(targetPath, contents) {
  const tempPath = path.join(os.tmpdir(), `aglit-dev-${path.basename(targetPath)}-${process.pid}`);
  writeAtomic(tempPath, contents);
  try {
    mustRun('sudo', ['mkdir', '-p', path.dirname(targetPath)]);
    mustRun('sudo', ['cp', tempPath, targetPath]);
    mustRun('sudo', ['chmod', '644', targetPath]);
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore cleanup
    }
  }
}

function ensureHostsRecords() {
  const hostsPath =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
      : '/etc/hosts';
  const current = fs.readFileSync(hostsPath, 'utf8');
  const next = upsertMarkedBlock(current, HOSTS_MARKER_BEGIN, HOSTS_MARKER_END, buildHostsBlock());
  for (const line of next.split(/\r?\n/)) {
    const [address, ...names] = line.split('#')[0].trim().split(/\s+/);
    if (address !== '127.0.0.1' && names.some(name => HOSTS_NAMES.includes(name.toLowerCase()))) {
      throw new Error(
        `Conflicting local-dev hosts entry in ${hostsPath}; resolve it before rerunning setup.`
      );
    }
  }
  if (next === current) {
    console.log(`Hosts already contain aglit.app local-dev records: ${hostsPath}`);
    return;
  }
  console.log(`Updating ${hostsPath} with aglit.app local-dev records...`);
  if (process.platform === 'win32') {
    fs.writeFileSync(hostsPath, next, 'utf8');
  } else {
    sudoWriteFile(hostsPath, next);
  }
  console.log(`Updated ${hostsPath}`);
}

function ensureLoopbackAlias() {
  if (process.platform !== 'darwin') {
    return;
  }
  console.log(`Ensuring lo0 alias ${LOCAL_DNS_BIND_ADDRESS} for scoped aglit.test DNS...`);
  mustRun('sudo', [
    'ifconfig',
    'lo0',
    'alias',
    LOCAL_DNS_BIND_ADDRESS,
    'netmask',
    '255.255.255.255',
  ]);
  sudoWriteFile('/Library/LaunchDaemons/com.aglit.local-dev-loopback.plist', LOOPBACK_ALIAS_PLIST);
  run('sudo', [
    'launchctl',
    'bootout',
    'system',
    '/Library/LaunchDaemons/com.aglit.local-dev-loopback.plist',
  ]);
  mustRun('sudo', [
    'launchctl',
    'bootstrap',
    'system',
    '/Library/LaunchDaemons/com.aglit.local-dev-loopback.plist',
  ]);
  console.log(`✓ lo0 alias ${LOCAL_DNS_BIND_ADDRESS} is persisted`);
}

function ensureDnsmasqWildcard() {
  if (process.platform !== 'darwin') {
    console.log(
      'Skipping dnsmasq/resolver setup (macOS only). Add a local wildcard DNS record for *.aglit.test on this OS.'
    );
    return;
  }

  ensureLoopbackAlias();
  ensureBrewPackage('dnsmasq');
  const prefix = brewPrefix();
  const confPath = path.join(prefix, 'etc', 'dnsmasq.conf');
  const snippetPath = path.join(prefix, 'etc', 'dnsmasq.d', 'aglit.test.conf');
  fs.mkdirSync(path.dirname(snippetPath), { recursive: true });

  let conf = fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : '';
  if (!conf.includes('conf-dir=')) {
    const confDirLine = `conf-dir=${path.join(prefix, 'etc', 'dnsmasq.d')},*.conf\n`;
    conf = `${conf.replace(/\s*$/, '')}\n${confDirLine}`;
    console.log(`Enabling dnsmasq conf-dir in ${confPath}`);
    writeAtomic(confPath, conf.endsWith('\n') ? conf : `${conf}\n`);
  }

  writeAtomic(snippetPath, DNSMASQ_CONF_SNIPPET);
  console.log(`✓ Wrote ${snippetPath}`);

  console.log('Restarting dnsmasq...');
  const restarted = run('sudo', ['brew', 'services', 'restart', 'dnsmasq'], { stdio: 'inherit' });
  if (restarted.status !== 0) {
    mustRun(
      'sudo',
      [path.join(prefix, 'opt', 'dnsmasq', 'sbin', 'dnsmasq'), '--keep-in-foreground'],
      {
        timeout: 1000,
      }
    );
  }

  sudoWriteFile('/etc/resolver/aglit.test', RESOLVER_CONTENTS);
  sudoWriteFile('/etc/resolver/aglit.app', RESOLVER_CONTENTS);
  sudoWriteFile('/etc/resolver/aglit.dev', RESOLVER_CONTENTS);
  console.log('✓ /etc/resolver/aglit.test now sends *.aglit.test queries to local dnsmasq');
}

function ensureCertificates() {
  if (process.platform === 'win32') {
    if (!commandExists('mkcert')) {
      throw new Error(
        'Install mkcert with winget install --id FiloSottile.mkcert --exact, reopen PowerShell, then rerun setup.'
      );
    }
  } else {
    if (!commandExists('brew')) {
      throw new Error('Homebrew is required to install mkcert on this Mac.');
    }
    ensureBrewPackage('mkcert');
    ensureBrewPackage('nss');
  }

  console.log('Trusting the local mkcert CA (may prompt for your password)...');
  mustRun('mkcert', ['-install'], { stdio: 'inherit' });

  fs.mkdirSync(CERT_DIR, { recursive: true });
  const caRoot = String(mustRun('mkcert', ['-CAROOT']).stdout || '').trim();
  try {
    const certificate = new X509Certificate(fs.readFileSync(CERT_FILE));
    const authority = new X509Certificate(fs.readFileSync(path.join(caRoot, 'rootCA.pem')));
    const privateKey = createPrivateKey(fs.readFileSync(KEY_FILE));
    const now = Date.now();
    const valid =
      Date.parse(certificate.validFrom) <= now &&
      Date.parse(certificate.validTo) > now + 30 * 24 * 60 * 60 * 1000 &&
      Date.parse(authority.validFrom) <= now &&
      Date.parse(authority.validTo) > now &&
      certificate.verify(authority.publicKey) &&
      certificate.checkPrivateKey(privateKey) &&
      LOCAL_DEV_TLS_HOSTS.every(host =>
        isIP(host)
          ? certificate.checkIP(host)
          : certificate.subjectAltName.split(', ').includes(`DNS:${host}`)
      );
    if (valid) {
      console.log('Existing local TLS certificate and key are valid; preserving them.');
      return;
    }
  } catch {}
  console.log(`Generating TLS certs in ${CERT_DIR}...`);
  mustRun('mkcert', ['-cert-file', CERT_FILE, '-key-file', KEY_FILE, ...LOCAL_DEV_TLS_HOSTS], {
    stdio: 'inherit',
    cwd: CERT_DIR,
  });
  console.log(`✓ Wrote ${CERT_FILE}`);
  console.log(`✓ Wrote ${KEY_FILE}`);
}

function ensureHttpsPortForwarder() {
  if (process.platform === 'win32') {
    const existing = mustRun('netsh.exe', ['interface', 'portproxy', 'show', 'v4tov4']);
    const records = String(existing.stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim().split(/\s+/));
    const listener = records.find(record => record[0] === '127.0.0.1' && record[1] === '443');
    if (listener && (listener[2] !== '127.0.0.1' || listener[3] !== '8788')) {
      throw new Error('An unrelated loopback :443 portproxy exists; refusing to replace it.');
    }
    if (!listener) {
      const occupied = run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'if (Get-NetTCPConnection -State Listen -LocalPort 443 -ErrorAction SilentlyContinue) { exit 1 }',
      ]);
      if (occupied.status !== 0) {
        throw new Error('Port 443 is occupied; refusing to replace or stop its owner.');
      }
      mustRun('netsh.exe', [
        'interface',
        'portproxy',
        'add',
        'v4tov4',
        'listenaddress=127.0.0.1',
        'listenport=443',
        'connectaddress=127.0.0.1',
        'connectport=8788',
      ]);
    }
    mustRun('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Start-Service iphlpsvc -ErrorAction Stop',
    ]);
    console.log('Loopback HTTPS :443 forwards to the local 8788 proxy');
    return;
  }
  const forwarderPath = path.join(__dirname, 'local-aglit-dev-443-forward.js');
  const nodePath = process.execPath;
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.aglit.local-dev-https</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${forwarderPath}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/aglit-dev-443.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/aglit-dev-443.err</string>
</dict>
</plist>
`;
  console.log('Installing local HTTPS :443 forwarder to 127.0.0.1:8788...');
  sudoWriteFile('/Library/LaunchDaemons/com.aglit.local-dev-https.plist', plist);
  run('sudo', [
    'launchctl',
    'bootout',
    'system',
    '/Library/LaunchDaemons/com.aglit.local-dev-https.plist',
  ]);
  mustRun('sudo', [
    'launchctl',
    'bootstrap',
    'system',
    '/Library/LaunchDaemons/com.aglit.local-dev-https.plist',
  ]);
  console.log('✓ https://console.aglit.app now forwards to the local 8788 proxy');
}

function verifyResolution() {
  const names = ['console.aglit.app', 'aglit.app', 'anthropic.aglit.app'];
  run('sudo', ['killall', '-HUP', 'mDNSResponder']);
  for (const name of names) {
    const result = run('python3', [
      '-c',
      `import socket; print(','.join(sorted({info[4][0] for info in socket.getaddrinfo('${name}', None)})))`,
    ]);
    const output = String(result.stdout || '').trim();
    const resolvedLocally = output.split(',').includes('127.0.0.1');
    if (resolvedLocally) {
      console.log(`✓ ${name} resolves to 127.0.0.1`);
    } else {
      console.warn(
        `! ${name} did not yet resolve to 127.0.0.1. Flush DNS if browsers still hit Cloudflare.`
      );
      console.warn(output || String(result.stderr || '').trim() || '(no resolver output)');
    }
  }
}

async function main() {
  if (process.platform === 'win32') {
    const admin = run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }',
    ]);
    if (admin.status !== 0) {
      throw new Error(
        'Run setup from an elevated PowerShell as your development user; hosts and loopback HTTPS setup require Administrator access.'
      );
    }
  } else if (process.platform !== 'darwin') {
    throw new Error('Automated local DNS/TLS setup supports macOS and Windows.');
  }

  console.log('Setting up this device for https://console.aglit.app local development');
  ensureCertificates();
  ensureHostsRecords();
  if (process.platform === 'darwin') ensureDnsmasqWildcard();
  ensureHttpsPortForwarder();
  if (process.platform === 'win32') {
    mustRun('ipconfig.exe', ['/flushdns']);
    const addresses = await require('dns').promises.lookup('console.aglit.app', { all: true });
    if (!addresses.length || addresses.some(address => address.address !== '127.0.0.1')) {
      throw new Error(
        'console.aglit.app does not resolve exclusively to loopback. Check conflicting hosts entries or DNS policy.'
      );
    }
    console.log('console.aglit.app resolves to 127.0.0.1');
    console.log('Local app origin: https://console.aglit.app/');
    console.log('Windows hosts entries are exact names, not wildcard DNS.');
    return;
  }
  run('sudo', ['dscacheutil', '-flushcache']);
  run('sudo', ['killall', '-HUP', 'mDNSResponder']);
  verifyResolution();
  console.log('');
  console.log('Local app origin: https://console.aglit.app');
  console.log('Vanity workspaces: https://<workspace>.aglit.app');
  console.log('Device APIs: https://<deviceId>-api.aglit.app');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
