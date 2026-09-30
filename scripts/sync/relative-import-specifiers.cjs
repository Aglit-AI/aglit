'use strict';

const ts = require('typescript');

// Parse executable imports. Bundled vendors retain source examples and JSDoc
// import types that do not reference files in the shipped bundle.
const collectRelativeImportSpecifiers = source =>
  [
    ...new Set(ts.preProcessFile(source, true, true).importedFiles.map(item => item.fileName)),
  ].filter(specifier => specifier.startsWith('.'));

module.exports = { collectRelativeImportSpecifiers };
