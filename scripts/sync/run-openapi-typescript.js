const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function generateOpenApiTypescriptContent({ rootDir, schemaPath }) {
  const cliPath = path.join(path.dirname(require('./types-tooling.cjs').resolve('openapi-typescript/package.json')), 'bin', 'cli.js');
  if (!fs.existsSync(cliPath)) {
    throw new Error(
      `openapi-typescript CLI not found at ${cliPath}; install workspace dependencies first`
    );
  }

  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-openapi-types-'));
  const temporaryOutputPath = path.join(temporaryRoot, 'generated.ts');
  try {
    execFileSync(process.execPath, [cliPath, schemaPath, '-o', temporaryOutputPath], {
      stdio: 'inherit',
      cwd: rootDir,
    });
    return fs.readFileSync(temporaryOutputPath, 'utf8');
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function writeFileIfChanged(filePath, content) {
  let existingContent = null;
  try {
    existingContent = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }
  if (existingContent === content) {
    return false;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, content);
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
  return true;
}

function runOpenApiTypescript({ rootDir, schemaPath, outputPath }) {
  return writeFileIfChanged(
    outputPath,
    generateOpenApiTypescriptContent({ rootDir, schemaPath })
  );
}

module.exports = {
  generateOpenApiTypescriptContent,
  runOpenApiTypescript,
  writeFileIfChanged,
};
