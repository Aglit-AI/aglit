'use strict';

const { execFile, spawnSync } = require('node:child_process');
const path = require('node:path');

const swift = '/usr/bin/swift';
const helper = path.join(__dirname, 'local-model.swift');
const name = process.platform === 'darwin' &&
  spawnSync(swift, [helper, '--probe'], { timeout: 8000, stdio: 'ignore' }).status === 0
  ? 'Apple Foundation Models' : undefined;

let busy = false;

// One short-lived, tool-free session per turn. Never pass room data on the command line.
async function ask({ request, context, edit }, signal) {
  if (!name) throw Error('The room model is unavailable.');
  if (busy) throw Error('The room model is busy. Try again shortly.');
  signal?.throwIfAborted();
  if (typeof request !== 'string' || !request.trim() || request.length > 1500 ||
      typeof context !== 'string' || context.length > 3500) {
    throw Error('Invalid room model input.');
  }

  const { intent, instructions } = await import('./project.mjs');
  const mode = edit ? 'HTML' : intent(request);
  const expected = mode === 'New' ? 'HTML' : mode;
  if (mode === 'New' || mode === 'Motif') context = '';
  busy = true;
  try {
    const output = await new Promise((resolve, reject) => {
      const child = execFile(swift, [helper], { signal, timeout: 25000, maxBuffer: 16384 },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify({ request, context, instructions:instructions(mode), field:expected }));
    });
    const { field, value } = JSON.parse(output);
    if (typeof value !== 'string' || !value.trim() || field !== expected) throw Error();
    return { field, value: value.trim() };
  } catch {
    signal?.throwIfAborted();
    throw Error('The room model could not answer. Try a shorter request.');
  } finally {
    busy = false;
  }
}

module.exports = { name, ask };
