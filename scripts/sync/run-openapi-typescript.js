const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function runOpenApiTypescript({ rootDir, schemaPath, outputPath }) {
  const cliPath = path.join(
    rootDir,
    'node_modules',
    'openapi-typescript',
    'bin',
    'cli.js'
  );
  if (!fs.existsSync(cliPath)) {
    throw new Error(
      `openapi-typescript CLI not found at ${cliPath}; install workspace dependencies first`
    );
  }

  execFileSync(process.execPath, [cliPath, schemaPath, '-o', outputPath], {
    stdio: 'inherit',
    cwd: rootDir,
  });
}

module.exports = { runOpenApiTypescript };
