'use strict';

const { performance } = require('node:perf_hooks');
const { realpathSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

const escapePattern = value => value.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
const normalizePath = value => value.replaceAll('\\', '/');

function inspectChunk(tree) {
  const references = new Set();
  const existingNames = new Set();
  let encode = true;
  const nodes = [tree];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.type === 'Identifier' && /^_0x[0-9a-f]+$/.test(node.name)) {
      existingNames.add(node.name);
    }
    if (typeof node.value === 'string' && !node.value.isWellFormed()) {
      encode = false;
    }
    if (['ImportDeclaration', 'ImportExpression', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) &&
        typeof node.source?.value === 'string') {
      references.add(node.source.value);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) nodes.push(child);
      } else if (value?.type) {
        nodes.push(value);
      }
    }
  }
  return { references, existingNames, encode };
}

function firstPartyObfuscation(packageRoot, sourceDirectories) {
  const loadDependency = createRequire(path.join(packageRoot, 'package.json'));
  const obfuscator = loadDependency('javascript-obfuscator');
  const roots = sourceDirectories.map(directory => normalizePath(realpathSync(directory)) + '/');
  let elapsedMs = 0;
  let transformed = 0;
  let indexedOnly = 0;

  return {
    name: 'aglit-first-party-obfuscation',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      if (config.build.sourcemap) throw new Error('First-party obfuscation requires a build without distributed source maps');
    },
    renderChunk: {
      order: 'post',
      handler(code, chunk) {
        const moduleIds = Object.keys(chunk.modules);
        if (moduleIds.length === 0 || moduleIds.some(id => !roots.some(root => normalizePath(id).startsWith(root)))) {
          return null;
        }

        const started = performance.now();
        const { references, existingNames, encode } = inspectChunk(this.parse(code));
        const result = obfuscator.obfuscate(code, {
          seed: 1,
          compact: true,
          controlFlowFlattening: false,
          deadCodeInjection: false,
          debugProtection: false,
          disableConsoleOutput: false,
          identifierNamesGenerator: 'hexadecimal',
          ignoreImports: true,
          renameGlobals: false,
          renameProperties: false,
          reservedNames: ['^(?!_0x[0-9a-f]+$).+$', ...Array.from(existingNames, name => '^' + name + '$')],
          reservedStrings: [
            '[^\\x20-\\x7e]',
            '^(?:\\.{1,2}/|/|assets/)',
            '!~\\{',
            ...Array.from(references, value => '^' + escapePattern(value) + '$'),
          ],
          selfDefending: false,
          simplify: false,
          stringArray: true,
          // The vendor encoder uses encodeURIComponent, which rejects lone surrogates.
          stringArrayEncoding: encode ? ['base64'] : [],
          stringArrayThreshold: 0.25,
          target: 'browser-no-eval',
          transformObjectKeys: false,
        }).getObfuscatedCode();

        elapsedMs += performance.now() - started;
        const newName = Array.from(result.matchAll(/\b_0x[0-9a-f]+\b/g), match => match[0])
          .some(name => !existingNames.has(name));
        if (!newName) return null;
        transformed++;
        if (!encode) indexedOnly++;
        return { code: result, map: null };
      },
    },
    generateBundle() {
      if (!transformed) this.error('First-party obfuscation found no eligible changed chunks');
      console.log('[first-party-obfuscation] ' + JSON.stringify({
        chunks: transformed,
        indexedOnly,
        durationMs: Math.round(elapsedMs),
      }));
    },
  };
}

module.exports = { firstPartyObfuscation };
