'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parseSelectedDownloadArgs(args) {
  if (args.length === 0) return undefined;
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    if (!['--keys', '--output'].includes(flag) || options[flag] || !args[index + 1]) {
      throw new Error('Scoped download requires --keys KEY[,KEY] --output NEW_FILE');
    }
    options[flag] = args[index + 1];
  }
  if (!options['--keys'] || !options['--output']) {
    throw new Error('Scoped download requires both --keys and --output');
  }
  const selectedKeys = [...new Set(options['--keys'].split(',').map(key => key.trim()))];
  if (selectedKeys.some(key => !/^[A-Z][A-Z0-9_]*$/.test(key))) {
    throw new Error('Invalid selected environment key');
  }
  return { selectedKeys, outputPath: path.resolve(options['--output']) };
}

function writeSelectedEnvFile({ selectedKeys, outputPath }, remoteSecrets) {
  if (!remoteSecrets || typeof remoteSecrets !== 'object' || Array.isArray(remoteSecrets)) {
    throw new Error('Invalid remote environment bundle');
  }
  const lines = selectedKeys.map(key => {
    if (!Object.hasOwn(remoteSecrets, key) || typeof remoteSecrets[key] !== 'string' || !remoteSecrets[key]) {
      throw new Error(`Selected setting is unavailable: ${key}`);
    }
    // A dotenv file, not executable shell text. Never log values or full bundles.
    return `${key}=${JSON.stringify(remoteSecrets[key])}`;
  });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true, mode: 0o700 });
  // Exclusive creation also rejects symlinks and preserves any existing credential.
  fs.writeFileSync(outputPath, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
}

module.exports = { parseSelectedDownloadArgs, writeSelectedEnvFile };
