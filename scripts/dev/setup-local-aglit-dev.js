#!/usr/bin/env node
'use strict';

/**
 * One-time local machine setup for https://app.aglit.dev/ local development (`agile.dev` is not an Aglit hostname).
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
const {
  CERT_DIR,
  CERT_FILE,
  KEY_FILE,
  LOCAL_DEV_TLS_HOSTS,
} = require('./local-aglit-dev-certs');

const HOSTS_MARKER_BEGIN = '# BEGIN aglit.test local-dev';
const HOSTS_MARKER_END = '# END aglit.test local-dev';
const HOSTS_NAMES = [
  'aglit.test',
  'app.aglit.test',
  'www.aglit.test',
  'aglit.dev',
  'app.aglit.dev',
  'www.aglit.dev',
  'app.localhost',
];
const LOCAL_DNS_BIND_ADDRESS = '10.0.0.1';
const DNSMASQ_CONF_SNIPPET = [
  '# aglit.test local-dev wildcard',
  `listen-address=${LOCAL_DNS_BIND_ADDRESS}`,
  'bind-interfaces',
  'address=/aglit.test/127.0.0.1',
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
    throw new Error(
      `Command failed (${command} ${args.join(' ')})${detail ? `:\n${detail}` : ''}`
    );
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
  if (begin >= 0 && end > begin) {
    const afterEnd = source.indexOf('\n', end);
    const replaceUntil = afterEnd >= 0 ? afterEnd + 1 : source.length;
    return `${source.slice(0, begin).replace(/\s*$/, '\n')}${block}${source.slice(replaceUntil)}`;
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
  const hostsPath = '/etc/hosts';
  const current = fs.readFileSync(hostsPath, 'utf8');
  const next = upsertMarkedBlock(current, HOSTS_MARKER_BEGIN, HOSTS_MARKER_END, buildHostsBlock());
  if (next === current) {
    console.log('✓ /etc/hosts already contains aglit.dev local-dev records');
    return;
  }
  console.log('Updating /etc/hosts with aglit.dev local-dev records...');
  sudoWriteFile(hostsPath, next);
  console.log('✓ /etc/hosts updated');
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
  sudoWriteFile(
    '/Library/LaunchDaemons/com.aglit.local-dev-loopback.plist',
    LOOPBACK_ALIAS_PLIST
  );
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
    console.log('Skipping dnsmasq/resolver setup (macOS only). Add a local wildcard DNS record for *.aglit.test on this OS.');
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
    mustRun('sudo', [path.join(prefix, 'opt', 'dnsmasq', 'sbin', 'dnsmasq'), '--keep-in-foreground'], {
      timeout: 1000,
    });
  }

  sudoWriteFile('/etc/resolver/aglit.test', RESOLVER_CONTENTS);
  sudoWriteFile('/etc/resolver/aglit.dev', RESOLVER_CONTENTS);
  console.log('✓ /etc/resolver/aglit.test now sends *.aglit.test queries to local dnsmasq');
}

function ensureCertificates() {
  if (!commandExists('brew')) {
    throw new Error('Homebrew is required to install mkcert on this Mac.');
  }
  ensureBrewPackage('mkcert');
  ensureBrewPackage('nss');

  console.log('Trusting the local mkcert CA (may prompt for your password)...');
  mustRun('mkcert', ['-install'], { stdio: 'inherit' });

  fs.mkdirSync(CERT_DIR, { recursive: true });
  console.log(`Generating TLS certs in ${CERT_DIR}...`);
  mustRun(
    'mkcert',
    ['-cert-file', CERT_FILE, '-key-file', KEY_FILE, ...LOCAL_DEV_TLS_HOSTS],
    { stdio: 'inherit', cwd: CERT_DIR }
  );
  console.log(`✓ Wrote ${CERT_FILE}`);
  console.log(`✓ Wrote ${KEY_FILE}`);
}

function ensureHttpsPortForwarder() {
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
  console.log('✓ https://app.aglit.dev now forwards to the local 8788 proxy');
}

function verifyResolution() {
  const names = ['app.aglit.dev', 'aglit.dev', 'anthropic.aglit.dev'];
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
      console.warn(`! ${name} did not yet resolve to 127.0.0.1. Flush DNS if browsers still hit Cloudflare.`);
      console.warn(output || String(result.stderr || '').trim() || '(no resolver output)');
    }
  }
}

function main() {
  if (process.platform === 'win32') {
    throw new Error('Use WSL or add equivalent hosts/cert records on Windows. This setup script is macOS-first.');
  }

  console.log('Setting up this device for https://app.aglit.dev local development');
  ensureCertificates();
  ensureHostsRecords();
  ensureDnsmasqWildcard();
  ensureHttpsPortForwarder();
  run('sudo', ['dscacheutil', '-flushcache']);
  run('sudo', ['killall', '-HUP', 'mDNSResponder']);
  verifyResolution();
  console.log('');
  console.log('Local app origin: https://app.aglit.dev');
  console.log('Vanity workspaces: https://<workspace>.aglit.dev');
  console.log('Device APIs: https://<deviceId>-api.aglit.dev');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
