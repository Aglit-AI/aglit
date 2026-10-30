#!/usr/bin/env node
'use strict';
// Bounded native component development. Uses an existing Electron/esbuild toolchain;
// never starts a managed runtime, touches an employee profile or enables remote access.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const toolsRoot = process.argv[2] || root;
if (process.argv.length > 3 || !path.isAbsolute(toolsRoot)) throw Error('Usage: node scripts/dev/computer-use-window.cjs [existing-toolchain-root]');
const tools = createRequire(path.join(toolsRoot, 'package.json'));
const esbuild = tools('esbuild');
const electron = tools('electron');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-computer-use-window-'));
fs.chmodSync(directory, 0o700);
const entry = path.join(directory, 'main.cjs');
const component = path.join(root, 'packages/desktop-app/electron/computer-use-window.ts');
const source = `
import { app, BrowserWindow } from 'electron';
import { createInterface } from 'node:readline';
import { setComputerUseWindowMode } from ${JSON.stringify(component)};
app.setPath('userData', ${JSON.stringify(path.join(directory, 'profile'))});
app.setName('Aglit window development');
let window;
const owner = {
  getWindow: () => window || null,
  createWindow: async () => {
    window = new BrowserWindow({ width: 640, height: 360, show: false, title: 'Aglit · window development' });
    await window.loadURL('data:text/html,<main style="font:20px system-ui;padding:40px"><h1>Aglit window development</h1><p>Native headed/headless shell component.</p><p>No account or remote access is connected.</p></main>');
  },
  focusWindow: () => { window.show();window.focus(); },
};
app.whenReady().then(async () => {
  await owner.createWindow();
  await setComputerUseWindowMode('headless', owner);
  const report = mode => console.log(JSON.stringify({mode,windowVisible:window.isVisible(),windowDestroyed:window.isDestroyed()}));
  report('headless'); console.log('h: headed · b: background · q: quit (60-second limit)');
  const input = createInterface({input:process.stdin});
  let tail = Promise.resolve();
  input.on('line', line => { tail = tail.then(async () => {
    if(line.trim() === 'q'){app.quit();return;}
    const mode = line.trim() === 'h' ? 'headed' : line.trim() === 'b' ? 'headless' : null;
    if(!mode){console.log('Use h, b or q.');return;}
    await setComputerUseWindowMode(mode, owner); report(mode);
  }).catch(error => { console.error(error.message); app.quit(); }); });
  input.on('close', () => app.quit());
  const timer = setTimeout(() => app.quit(),60000);
  app.once('will-quit', () => { clearTimeout(timer);input.close(); });
});
`;
let child;
try {
  esbuild.buildSync({ stdin: { contents: source, resolveDir: root, loader: 'ts' }, outfile: entry, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(electron, [entry], { env, stdio: 'inherit' });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
  child.once('close', code => { fs.rmSync(directory, { recursive: true, force: true }); process.exitCode = code ?? 1; });
} catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
