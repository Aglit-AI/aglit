#!/usr/bin/env node
const path = require('node:path');
const { runOpenApiTypescript } = require('./run-openapi-typescript');
const rootDir = path.resolve(__dirname, '../..');
runOpenApiTypescript({
  rootDir,
  schemaPath: path.join(rootDir, 'packages/types/schema/private-sites.openapi.yaml'),
  outputPath: path.join(rootDir, 'packages/types/src/generated/private-sites-api.ts'),
});
