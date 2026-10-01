// Focused behavioral checks execute TypeScript one file at a time. Building a complete
// compiler graph in every Jest worker exhausted the heap even for a three-case unit test.
// Semantic checking remains a separate modular type-check/commit step.
const original = require('./jest.config.js');
const { globals: originalGlobals, ...base } = original;
const { 'ts-jest': compiler, ...globals } = originalGlobals || {};

module.exports = {
  ...base,
  rootDir: __dirname,
  globals,
  transform: {
    ...base.transform,
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        ...compiler,
        tsconfig: { ...compiler?.tsconfig, isolatedModules: true },
        diagnostics: false,
      },
    ],
  },
};
