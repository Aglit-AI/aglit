const { execFileSync, spawn } = require('child_process');
const { once } = require('node:events');
const fs = require('fs');
const os = require('os');
const path = require('path');

function openApiCli() {
  const cliPath = path.join(path.dirname(require('./types-tooling.cjs').resolve('openapi-typescript/package.json')), 'bin', 'cli.js');
  if (!fs.existsSync(cliPath)) {
    throw new Error(
      `openapi-typescript CLI not found at ${cliPath}; install workspace dependencies first`
    );
  }
  return cliPath;
}

function generateOpenApiTypescriptContent({ rootDir, schemaPath }) {
  const cliPath = openApiCli();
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

// The Dev API supervisor cancels a slow sync with SIGTERM. A synchronous
// child outlives that timeout and keeps compiling alongside the next Worker.
async function generatePublicApiTypescriptContent({ rootDir, schemaPath }) {
  const cliPath = openApiCli();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-openapi-types-'));
  const output = path.join(directory, 'generated.ts');
  let child;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    if (child && child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
  };
  process.on('SIGTERM', cancel);
  process.on('SIGINT', cancel);
  try {
    child = spawn(process.execPath, [cliPath, schemaPath, '-o', output], {
      stdio: 'inherit',
      cwd: rootDir,
    });
    const [code, signal] = await once(child, 'close');
    if (cancelled || code !== 0) throw Error(`Public API type generation stopped (${signal ?? code})`);
    return fs.readFileSync(output, 'utf8');
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
    fs.rmSync(directory, { recursive: true, force: true });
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
  generatePublicApiTypescriptContent,
  runOpenApiTypescript,
  writeFileIfChanged,
};
