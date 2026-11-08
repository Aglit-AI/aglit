import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const label = 'ai.aglit.computer-use';
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Use a distinct startup owner even while preserving the signed desktop's
 * existing bundle identifier. Never replace Mini Computer's login item. */
export function setComputerUseStartup(enabled: boolean): void {
  const executable = app.getPath('exe');
  const root = path.dirname(app.getPath('userData'));
  if (fs.existsSync(path.join(root, 'cli-startup.json'))) {
    const environment = require('../shared/desktop-environment.cjs').packagedDescriptor()?.environment || 'production';
    require('../../cli/src/startup.cjs').setStartup({root,profile:app.getPath('userData'),environment,executable},enabled);
    return;
  }
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: enabled, name: 'Aglit Computer Use', path: executable, args: ['--computer-use'] });
    return;
  }
  if (process.platform !== 'darwin') throw new Error('Unsupported Computer Use startup platform');
  const directory = path.join(os.homedir(), 'Library/LaunchAgents');
  const file = path.join(directory, label + '.plist');
  fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
  if (fs.realpathSync(directory) !== directory || fs.lstatSync(directory).isSymbolicLink()) throw new Error('Canonical LaunchAgents directory required');
  let startupPath: string | undefined;
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.size > 65536)
      throw new Error('Original Computer Use startup owner required');
    const previous = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }));
    let sameInstallation = JSON.stringify(previous.ProgramArguments) === JSON.stringify([executable, '--computer-use']);
    if (!sameInstallation) {
      // An npm update keeps the original installation's private rollback receipt.
      // Accept only that exact prior executable, never an arbitrary login item.
      const root = path.dirname(app.getPath('userData'));
      const receiptFile = path.join(root, 'installation.previous.json');
      if (path.basename(root) === 'Aglit Computer Use' && fs.existsSync(receiptFile)) {
        const receiptStat = fs.lstatSync(receiptFile);
        if (receiptStat.isFile() && !receiptStat.isSymbolicLink() && receiptStat.nlink === 1 && receiptStat.uid === process.getuid?.() && !(receiptStat.mode & 0o077) && receiptStat.size <= 65536) {
          const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
          sameInstallation = receipt.kind === 'aglit-computer-use-installation-v1' && receipt.root === root && receipt.profile === app.getPath('userData') &&
            typeof receipt.executable === 'string' && receipt.executable.startsWith(root + path.sep) && fs.realpathSync(receipt.executable) === receipt.executable &&
            JSON.stringify(previous.ProgramArguments) === JSON.stringify([receipt.executable, '--computer-use']);
        }
      }
    }
    if (previous.Label !== label || !sameInstallation)
      throw new Error('Unrelated startup entry preserved');
    const configuredPath = previous.EnvironmentVariables?.PATH;
    if (configuredPath !== undefined) {
      if (typeof configuredPath !== 'string' || !configuredPath || configuredPath.length > 32768 || /[\0\r\n]/.test(configuredPath)) throw new Error('Invalid Computer Use startup PATH');
      startupPath = configuredPath;
    }
  } else if (!enabled) return;
  const target = `gui/${process.getuid?.()}/${label}`;
  if (!enabled) {
    execFileSync('/bin/launchctl', ['disable', target], { timeout: 10000, stdio: 'ignore' });
    fs.unlinkSync(file);
    return;
  }
  const source = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(executable)}</string><string>--computer-use</string></array>
<key>RunAtLoad</key><true/>${startupPath ? `<key>EnvironmentVariables</key><dict><key>PATH</key><string>${escape(startupPath)}</string></dict>` : ''}</dict></plist>\n`;
  const stage = path.join(path.dirname(app.getPath('userData')), 'startup.plist');
  fs.writeFileSync(stage, source, { flag: 'wx', mode: 0o600 });
  try { fs.renameSync(stage, file); } finally { if (fs.existsSync(stage)) fs.unlinkSync(stage); }
  execFileSync('/bin/launchctl', ['enable', target], { timeout: 10000, stdio: 'ignore' });
}
