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
async function ask({ request, context, fields }, signal) {
  if (!name) throw Error('The room model is unavailable.');
  if (busy) throw Error('The room model is busy. Try again shortly.');
  signal?.throwIfAborted();
  if (typeof request !== 'string' || !request.trim() || request.length > 1500 ||
      typeof context !== 'string' || context.length > 3500 ||
      !Array.isArray(fields) || !fields.length || fields.length > 16 ||
      fields.some(field => typeof field !== 'string' || !/^[A-Za-z ]{1,30}$/.test(field))) {
    throw Error('Invalid room model input.');
  }

  const question = /^(?:hi|hey|hello|what|why|how|when|where|who|which|tell me|explain|describe|summarize|do you know|(?:can|could|would) you tell)\b/i.test(request.trim());
  busy = true;
  try {
    const { valid, choices } = await import('./project.mjs');
    const output = await new Promise((resolve, reject) => {
      const child = execFile(swift, [helper], { signal, timeout: 25000, maxBuffer: 16384 },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify({ request, context, fields, question, choices }));
    });
    const { field, value } = JSON.parse(output);
    if (typeof value !== 'string' || !value.trim() ||
        (field !== 'Reply' && (!fields.includes(field) || !valid(field, value.trim())))) throw Error();
    return { field, value: value.trim() };
  } catch {
    signal?.throwIfAborted();
    throw Error('The room model could not answer. Try a shorter request.');
  } finally {
    busy = false;
  }
}

module.exports = { name, ask };
