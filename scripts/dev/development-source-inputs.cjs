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
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify([...inputs].sort()), { mode: 0o600 });
  return result;
}

function readDevelopmentInputs(file) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(value) || !value.length || value.some(entry => typeof entry !== 'string' || !path.isAbsolute(entry)))
    throw Error('Development compiler input graph unavailable');
  return new Set(value.map(entry => path.normalize(entry)));
}

module.exports = { recordDevelopmentInputs, readDevelopmentInputs };
