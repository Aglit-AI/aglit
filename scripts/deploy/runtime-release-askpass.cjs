#!/usr/bin/env node
'use strict';

// CI publisher only. Git consumes stdout directly; never log the credential.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
try {
  if (process.argv.length !== 3) throw Error();
  const prompt = /^(Username|Password) for '(https:\/\/[^']+)':\s*$/.exec(process.argv[2]);
  if (!prompt) throw Error();
  const origin = new URL(prompt[2]);
  if (origin.protocol !== 'https:' || origin.hostname !== 'github.com' || origin.port || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash ||
      (origin.username && origin.username !== 'x-access-token')) throw Error();
  if (prompt[1] === 'Username') process.stdout.write('x-access-token\n');
  else {
    const executable = process.env.AGLIT_RUNTIME_GITHUB_EXECUTABLE;
    if (typeof executable !== 'string' || !path.isAbsolute(executable)) throw Error();
    const token = execFileSync(executable, ['auth', 'token', '--hostname', 'github.com'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 4096,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    }).trim();
    if (!/^[A-Za-z0-9_]{20,512}$/.test(token)) throw Error();
    process.stdout.write(token + '\n');
  }
} catch {
  process.stderr.write('GitHub runtime publisher credential unavailable\n');
  process.exitCode = 1;
}
