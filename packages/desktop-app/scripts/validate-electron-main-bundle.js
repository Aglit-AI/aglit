#!/usr/bin/env node

/**
 * Validates Electron main syntax and its required runtime resources.
 * Helps catch truncated/corrupted builds before we ship a broken app.asar.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { rootSkillRuntimeResources } = require('./utils/root-skill-runtime-resources.cjs');

function loadAsarModule() {
  const candidates = ['@electron/asar', 'asar'];
  for (const mod of candidates) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      return require(mod);
    } catch {
      /* continue */
    }
  }

  // Fallback: try the copy bundled with app-builder-lib (used by electron-builder)
  try {
    const asarPath = require.resolve('app-builder-lib/out/asar/asar');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(asarPath);
  } catch {
    return null;
  }
}

function assertNonEmpty(source, label) {
  const length = getSourceLength(source);
  if (length <= 0) {
    throw new Error(`${label} is empty - bundle may be corrupted`);
  }
}

function getSourceLength(source) {
  if (typeof source === 'string') {
    return Buffer.byteLength(source);
  }
  if (Buffer.isBuffer(source)) {
    return source.length;
  }
  if (ArrayBuffer.isView(source)) {
    return source.byteLength;
  }
  if (source instanceof ArrayBuffer) {
    return source.byteLength;
  }
  if (Array.isArray(source)) {
    return source.length;
  }
  return 0;
}

function sourceToUtf8(source, label) {
  if (typeof source === 'string') {
    return source;
  }
  if (Buffer.isBuffer(source)) {
    return source.toString('utf8');
  }
  if (ArrayBuffer.isView(source)) {
    return Buffer.from(source.buffer, source.byteOffset, source.byteLength).toString('utf8');
  }
  if (source instanceof ArrayBuffer) {
    return Buffer.from(source).toString('utf8');
  }
  if (Array.isArray(source)) {
    return Buffer.from(source).toString('utf8');
  }
  throw new Error(
    `${label} has unsupported source type: ${Object.prototype.toString.call(source)}`
  );
}

function parseSource(source, label) {
  const text = sourceToUtf8(source, label);
  if (/\bcreateGeminiRouter\b|@google\/gemini-cli/.test(text)) {
    throw new Error(`${label} includes retired Gemini runtime code; rebuild the complete current source`);
  }
  try {
    // vm.Script parses without executing, so we can detect truncation quickly
    new vm.Script(text, { filename: label });
  } catch (error) {
    const reason = error && error.message ? error.message : 'unknown parse error';
    throw new Error(`${label} failed syntax check: ${reason}`);
  }
}

function validateMainRuntimeResources(mainPath) {
  for (const relativePath of rootSkillRuntimeResources) {
    const resourcePath = path.join(path.dirname(mainPath), relativePath);
    let resource;
    try {
      resource = fs.readFileSync(resourcePath);
    } catch (error) {
      throw new Error(
        `Electron main runtime resource unavailable at ${resourcePath}: ${error.message}`
      );
    }
    assertNonEmpty(resource, `Electron main runtime resource ${resourcePath}`);
  }
}

function validateMainFile(mainPath) {
  const resolvedPath = path.resolve(mainPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Electron main bundle not found at ${resolvedPath}`);
  }

  const source = fs.readFileSync(resolvedPath);
  assertNonEmpty(source, 'Electron main bundle');
  parseSource(source, resolvedPath);
  validateMainRuntimeResources(resolvedPath);
}

function getAsarEntryCandidates(asarEntryPath) {
  const trimmed = asarEntryPath.replace(/^[/\\]+/, '');
  const forward = trimmed.replace(/\\/g, '/');
  const back = trimmed.replace(/\//g, '\\');
  const candidates = [asarEntryPath, trimmed, forward, `/${forward}`, back, `\\${back}`];
  return Array.from(new Set(candidates));
}

function validateMainFromExtractAll(asar, resolvedAsar, asarEntryPath) {
  if (typeof asar.extractAll !== 'function') {
    throw new Error(`asar entry ${asarEntryPath} not found`);
  }

  const os = require('os');
  const crypto = require('crypto');
  const tmpDir = path.join(os.tmpdir(), `aglit-asar-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    asar.extractAll(resolvedAsar, tmpDir);
    const candidates = getAsarEntryCandidates(asarEntryPath).map(candidate =>
      candidate.replace(/^[/\\]+/, '')
    );
    let sourcePath = null;
    for (const candidate of candidates) {
      const filePath = path.join(tmpDir, candidate);
      if (fs.existsSync(filePath)) {
        sourcePath = filePath;
        break;
      }
    }
    if (!sourcePath) {
      throw new Error(`asar entry ${asarEntryPath} not found after extraction`);
    }
    const source = fs.readFileSync(sourcePath);
    assertNonEmpty(source, `asar entry ${asarEntryPath}`);
    parseSource(source, `${resolvedAsar}:${asarEntryPath}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function validateMainFromAsar(
  asarPath,
  asarEntryPath = 'dist-electron/desktop-app/electron/main.js'
) {
  const resolvedAsar = path.resolve(asarPath);
  if (!fs.existsSync(resolvedAsar)) {
    throw new Error(`app.asar not found at ${resolvedAsar}`);
  }

  // Electron output is unpacked by electron-builder. Check the physical runtime
  // path as well as archive syntax; a dependency copy elsewhere cannot satisfy
  // the inlined module's __dirname-relative read.
  validateMainRuntimeResources(
    path.join(`${resolvedAsar}.unpacked`, asarEntryPath.replace(/\\/g, '/').replace(/^\/+/, ''))
  );

  // Lazy-require to avoid adding a hard dependency; fall back to app-builder-lib copy
  const asar = loadAsarModule();
  if (!asar) {
    console.warn('⚠️  Skipping app.asar validation because the "asar" module is not available');
    return;
  }

  const extractor =
    (typeof asar.extractFile === 'function' && asar.extractFile.bind(asar)) ||
    (typeof asar.extractFileFromArchive === 'function' &&
      ((archive, file) => asar.extractFileFromArchive(archive, file)));

  if (extractor) {
    const candidates = new Set(getAsarEntryCandidates(asarEntryPath));
    const addCandidateVariants = value => {
      for (const candidate of getAsarEntryCandidates(value)) {
        candidates.add(candidate);
      }
    };

    let firstError = null;
    let lastError = null;
    for (const candidate of candidates) {
      try {
        const source = extractor(resolvedAsar, candidate);
        assertNonEmpty(source, `asar entry ${candidate}`);
        parseSource(source, `${resolvedAsar}:${candidate}`);
        return;
      } catch (error) {
        if (!firstError) {
          firstError = error;
        }
        lastError = error;
      }
    }

    // Fallback: locate the exact entry path from the asar index (Windows can
    // store backslash paths that don't match our candidate variants).
    if (typeof asar.listPackage === 'function') {
      try {
        const entries = asar.listPackage(resolvedAsar);
        const normalizedTarget = asarEntryPath.replace(/\\/g, '/').toLowerCase();
        const matches = entries.filter(entry => {
          const normalizedEntry = entry.replace(/\\/g, '/').toLowerCase();
          return normalizedEntry.endsWith(normalizedTarget);
        });
        for (const match of matches) {
          addCandidateVariants(match);
        }

        for (const candidate of candidates) {
          try {
            const source = extractor(resolvedAsar, candidate);
            assertNonEmpty(source, `asar entry ${candidate}`);
            parseSource(source, `${resolvedAsar}:${candidate}`);
            return;
          } catch (error) {
            if (!firstError) {
              firstError = error;
            }
            lastError = error;
          }
        }
      } catch (error) {
        if (!firstError) {
          firstError = error;
        }
        lastError = error;
      }
    }

    try {
      validateMainFromExtractAll(asar, resolvedAsar, asarEntryPath);
      return;
    } catch (error) {
      if (firstError && error && firstError !== error) {
        const combined = new Error(
          `${error.message} (earlier extractor error: ${firstError.message})`
        );
        combined.cause = error;
        throw combined;
      }
      throw error || firstError || lastError;
    }
  }

  if (typeof asar.extractAll === 'function') {
    validateMainFromExtractAll(asar, resolvedAsar, asarEntryPath);
    return;
  }

  console.warn('⚠️  Skipping app.asar validation because no extractFile API is available');
}

module.exports = {
  validateMainFile,
  validateMainFromAsar,
};
