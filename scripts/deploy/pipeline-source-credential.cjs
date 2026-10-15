#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
function credentials(action, input, token) {
  if (action !== 'get') return '';
  const fields = Object.fromEntries(input.trim().split('\n').map(line => { const i = line.indexOf('='); if (i < 1) throw Error('Invalid credential request'); return [line.slice(0, i), line.slice(i + 1)]; }));
  // Newer Git versions advertise credential protocol capabilities and can
  // supply a configured username. Neither changes the destination or our
  // returned identity; never echo request fields into the credential response.
  if (Object.keys(fields).some(key => !['protocol','host','path','username','wwwauth[]','capability[]'].includes(key)) || fields.protocol !== 'https' || fields.host !== 'github.com' || fields.path?.toLowerCase() !== 'aglit-ai/monorepo.git') throw Error('Credential destination denied');
  const value = token();
  if (!/^[A-Za-z0-9_]{20,512}$/.test(value)) throw Error('Credential unavailable');
  return 'username=x-access-token\npassword=' + value + '\n\n';
}
module.exports = { credentials };
if (require.main === module) {
  try {
    const input = fs.readFileSync(0, 'utf8'); if (input.length > 4096) throw Error('Credential request too large');
    const output = credentials(process.argv[2], input, () => {
      const executable = process.env.AGLIT_PIPELINE_SOURCE_GITHUB_EXECUTABLE;
      if (!executable || !path.isAbsolute(executable)) throw Error('Existing GitHub identity unavailable');
      return execFileSync(executable, ['auth','token','--hostname','github.com'], { encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:15000, maxBuffer:4096, env:{...process.env,GH_PROMPT_DISABLED:'1'} }).trim();
    });
    // Git alone consumes this pipe. Never log or persist the credential.
    process.stdout.write(output);
  } catch { console.error('Pipeline source credential unavailable'); process.exitCode = 1; }
}
