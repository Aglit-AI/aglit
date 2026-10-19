#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { configAt } = require('./package-cd.cjs');
const args = process.argv.slice(2).filter(arg => arg !== '--');
if (args.length !== 2 || args[0] !== '--config') throw Error('Usage: install-package-cd.cjs --config <absolute-file>');
const file = path.resolve(args[1]), config = configAt(file);
fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
const runner = path.join(__dirname, 'package-cd.cjs');
const xml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
if (process.platform === 'darwin') {
  execFileSync('pnpm', ['--version'], { stdio: 'ignore', timeout: 20000 });
  const label = 'ai.aglit.package-cd', domain = `gui/${process.getuid()}`;
  try { execFileSync('launchctl', ['print', `${domain}/${label}`], { stdio: 'ignore' }); throw Error('Package CD is already installed; keep its source path or stop it before replacing its definition'); }
  catch (error) { if (error.status === undefined) throw error; }
  const directory = path.join(os.homedir(), 'Library/LaunchAgents');
  fs.mkdirSync(directory, { recursive: true });
  const plist = path.join(directory, `${label}.plist`);
  const log = path.join(config.stateDirectory, 'runner.log');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[process.execPath, runner, '--config', file].map(arg => `<string>${xml(arg)}</string>`).join('')}</array>
<key>StartInterval</key><integer>${config.intervalSeconds}</integer><key>RunAtLoad</key><true/>
<key>WorkingDirectory</key><string>${xml(path.resolve(__dirname, '../../..'))}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH || '')}</string></dict>
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>\n`;
  fs.writeFileSync(plist, body, { mode: 0o600 });
  execFileSync('plutil', ['-lint', plist], { stdio: 'inherit' });
  execFileSync('launchctl', ['bootstrap', domain, plist], { stdio: 'inherit' });
  console.log(`Installed ${label}: poll every ${config.intervalSeconds}s. Status: ${config.stateDirectory}`);
} else {
  throw Error('Install the cd:watch command with the existing native service manager on this platform; this installer supports macOS LaunchAgents');
}
