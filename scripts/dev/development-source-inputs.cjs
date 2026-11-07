"use strict";
const fs = require('node:fs');
const path = require('node:path');

/** Source profiles record the compiler's actual inputs, never a guessed list of
 * package roots. This contains paths only; no source or environment values. */
function recordDevelopmentInputs(result, options) {
  const file = process.env.AGLIT_DEV_SOURCE_INPUTS_FILE;
  if (process.env.NODE_ENV !== 'development' || !file) return result;
  if (!path.isAbsolute(file) || !result.metafile?.inputs)
    throw Error('Development compiler input graph required');
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  if (!Array.isArray(previous) || previous.some(value => typeof value !== 'string' || !path.isAbsolute(value)))
    throw Error('Invalid development compiler input graph');
  const inputs = new Set(previous);
  for (const input of Object.keys(result.metafile.inputs)) {
    // esbuild plugin namespaces are not filesystem inputs.
    if (/^[a-z][a-z-]*:/i.test(input) && !/^[a-z]:[/\\]/i.test(input)) continue;
    inputs.add(path.resolve(options.absWorkingDir || process.cwd(), input));
  }
  // Source-native modules remain external to the sealed artifact. Their direct
  // paths are still real execution inputs, including native owner adapters that
  // deliberately cannot be bundled into the secondary source graph.
  const root = path.resolve(__dirname, '../..');
  for (const output of Object.values(result.metafile.outputs || {})) {
    for (const entry of output.imports || []) {
      if (entry.external && path.isAbsolute(entry.path) && entry.path.startsWith(root + path.sep) &&
          !entry.path.split(path.sep).includes('node_modules')) inputs.add(entry.path);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify([...expandDevelopmentInputs(inputs)].sort()), { mode: 0o600 });
  return result;
}

/** Shared package exports are compiled before bundling. Watch their authored inputs too,
 * including when dist is a symlink to a device-owned generated output directory. */
function expandDevelopmentInputs(inputs) {
  const result = new Set(inputs);
  const boundaries = [
    ['packages/runtime-api/dist/node', 'packages/runtime-api/src/node'],
    ['packages/types/dist', 'packages/types/src'],
  ];
  for (const [output, source] of boundaries) {
    let compiled;
    try { compiled = fs.realpathSync(path.resolve(__dirname, '../..', output)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const input of inputs) {
      const relative = path.relative(compiled, input);
      if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.endsWith('.js')) continue;
      result.add(path.resolve(__dirname, '../..', source, relative.slice(0, -3) + '.ts'));
    }
  }
  return result;
}

function readDevelopmentInputs(file) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(value) || !value.length || value.some(entry => typeof entry !== 'string' || !path.isAbsolute(entry)))
    throw Error('Development compiler input graph unavailable');
  return expandDevelopmentInputs(value.map(entry => path.normalize(entry)));
}

module.exports = { recordDevelopmentInputs, readDevelopmentInputs };
