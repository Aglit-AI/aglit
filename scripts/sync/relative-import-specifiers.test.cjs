'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { collectRelativeImportSpecifiers } = require('./relative-import-specifiers.cjs');

test('checks executable static, dynamic, re-export, and CommonJS relative imports', () => {
  const source = [
    "import value from './static.js';",
    "import './side-effect.js';",
    "export { value } from './export.js';",
    "const lazy = import('./lazy.js');",
    "const dependency = require('./required.cjs');",
    "const duplicate = require('./required.cjs');",
    "const builtin = require('node:fs');",
  ].join('\n');
  assert.deepEqual(collectRelativeImportSpecifiers(source), [
    './static.js',
    './side-effect.js',
    './export.js',
    './lazy.js',
    './required.cjs',
  ]);
});

test('ignores bundled source comments, JSDoc import types, and quoted source examples', () => {
  const source = [
    "// const expression = require('./Expression.js');",
    "/** @type {import('../../types/dispatcher')} */",
    `const example = "require('./Matcher.js')";`,
    "const executable = require('./real.cjs');",
  ].join('\n');
  assert.deepEqual(collectRelativeImportSpecifiers(source), ['./real.cjs']);
});
