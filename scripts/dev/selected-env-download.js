'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parse } = require('dotenv');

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
    return serializeSetting(key, remoteSecrets[key]);
  });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true, mode: 0o700 });
  // Exclusive creation also rejects symlinks and preserves any existing credential.
  fs.writeFileSync(outputPath, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
}

// dotenv does not unescape JSON strings. Require an exact canonical-parser round trip.
function serializeSetting(key, value) {
  for (const quote of ["'", '"', '`']) {
    const line = `${key}=${quote}${value}${quote}`;
    const parsed = parse(line);
    if (Object.keys(parsed).length === 1 && parsed[key] === value) return line;
  }
  throw new Error(`Selected setting cannot be represented safely: ${key}`);
}

function parseSelectedInstallArgs(args) {
  if (!args.includes('--input') || args.includes('--output')) {
    throw new Error('Selected install requires --keys KEY[,KEY] --input FILE');
  }
  const options = parseSelectedDownloadArgs(args.map(arg => arg === '--input' ? '--output' : arg));
  return { selectedKeys: options.selectedKeys, inputPath: options.outputPath };
}

function readRegularFile(filePath, allowMissing = false) {
  // Check every component, including dangling symlinks. Never follow credential aliases.
  const resolved = path.resolve(filePath);
  const parts = resolved.slice(path.parse(resolved).root.length).split(path.sep);
  let current = path.parse(resolved).root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink paths are not supported');
    } catch (error) {
      if (allowMissing && current === resolved && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('Expected a regular file');
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function installSelectedEnvFile({ selectedKeys, inputPath }, targetPath) {
  const source = parse(readRegularFile(inputPath));
  const replacements = new Map(selectedKeys.map(key => {
    if (!Object.hasOwn(source, key) || !source[key]) throw new Error(`Selected setting is unavailable: ${key}`);
    return [key, serializeSetting(key, source[key])];
  }));
  const original = readRegularFile(targetPath, true);
  // Match dotenv's assignment grammar to handle export, comments and multiline values.
  const assignment = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/mg;
  const seen = new Set();
  let merged = (original || '').replace(assignment, (match, key) => {
    if (!replacements.has(key)) return match;
    seen.add(key);
    return `${match.match(/^\s*/)[0]}${replacements.get(key)}${match.match(/\s*$/)[0]}`;
  });
  for (const [key, line] of replacements) {
    if (!seen.has(key)) merged += `${merged && !merged.endsWith('\n') ? '\n' : ''}${line}\n`;
  }
  const before = parse(original || '');
  const after = parse(merged);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after), ...selectedKeys])) {
    if (after[key] !== (replacements.has(key) ? source[key] : before[key])) {
      throw new Error('Selected merge did not preserve dotenv values');
    }
  }
  const temporaryPath = path.join(path.dirname(targetPath), `.env-install-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporaryPath, merged, { flag: 'wx', mode: 0o600 });
    // Refuse a concurrent edit instead of overwriting it.
    if (readRegularFile(targetPath, true) !== original) throw new Error('Target changed during installation');
    fs.renameSync(temporaryPath, targetPath);
  } finally {
    try { fs.unlinkSync(temporaryPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

module.exports = { parseSelectedDownloadArgs, writeSelectedEnvFile, parseSelectedInstallArgs, installSelectedEnvFile };
