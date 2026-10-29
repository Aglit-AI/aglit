'use strict';

// Source-only banner; this never grants development authority.
function installCustomerDevelopmentStartupDiagnostics() {
  if (process.platform !== 'darwin' || process.type !== 'browser') return;
  const descriptor = Object.getOwnPropertyDescriptor(process, Symbol.for('aglit.signed-customer-development-v1'));
  if (!descriptor || descriptor.writable || descriptor.configurable || !Object.isFrozen(descriptor.value) ||
      descriptor.value?.kind !== 'aglit-signed-customer-development-v1' || typeof descriptor.value.assertCurrent !== 'function') return;
  descriptor.value.assertCurrent();
  const installed = Symbol.for('aglit.customer-development-startup-diagnostics-v1');
  if (Object.hasOwn(process, installed)) return;
  Object.defineProperty(process, installed, { value: true });
  // Diagnostic writes use only the inherited launchd stderr descriptor. Admission
  // continues to use original-fs below; this does not open another log or profile.
  const startupDiagnosticFs = require('node:fs');
  let startupPhase = 'source-compile', startupFailed = false;
  function publicStartupModule(value) {
    const file = String(value).replace(/\\/g, '/');
    if (/^(?:node:internal|electron:js2c)\/[A-Za-z0-9_./-]{1,180}$/.test(file)) return file;
    const source = /(?:^|\/)((?:packages\/)?(?:desktop-app|host-app|sdk|types)\/(?:electron|api|scripts|shared|src)\/[A-Za-z0-9_./-]{1,180})$/.exec(file);
    if (source) return source[1];
    const dependency = /(?:^|\/)node_modules\/((?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+){0,8})$/.exec(file);
    if (dependency) return ('node_modules/' + dependency[1]).slice(0, 200);
    if (/^\/(?:usr\/(?:bin|sbin)|bin|sbin)\/[A-Za-z0-9_.-]+$/.test(file)) return file;
    return '<private-module>';
  }
  function startupMessage(value) {
    if (typeof value !== 'string') return 'A non-Error startup rejection occurred';
    return value.slice(0, 4096)
      .replace(/\b(?:https?|wss?):\/\/[^\s'"<>]+/gi, '<url>')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '<email>')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
      .replace(/\b(password|passphrase|token|authorization|cookie|secret|api[_-]?key)\b[^\r\n]*/gi, '$1 <redacted>')
      .replace(/\b(?:sk-|gh[pousr]_|Bearer\s+)[A-Za-z0-9_./+=-]+/g, '<redacted>')
      .replace(/(['"])(\/[^'"\r\n]+)\1/g, (_, quote, file) => quote + publicStartupModule(file) + quote)
      .replace(/(?:\/Users\/|\/private\/|\/Volumes\/|\/var\/|\/tmp\/)[^\r\n'"),;]*/g, '<private-path>')
      .replace(/\b[A-Za-z0-9_+/=-]{40,}\b/g, '<value>')
      .replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 384);
  }
  function startupFrames(stack) {
    if (typeof stack !== 'string') return [];
    return stack.slice(0, 8192).split('\n').slice(1, 17).flatMap(line => {
      const match = /^\s*at\s+(?:(.*?)\s+\()?(.+?):([0-9]+):([0-9]+)\)?\s*$/.exec(line);
      if (!match || ![Number(match[3]),Number(match[4])].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 100000000)) return [];
      const frame = { module: publicStartupModule(match[2]), line: Number(match[3]), column: Number(match[4]) };
      if (match[1] && /^[A-Za-z0-9_$.[\] <>:-]{1,80}$/.test(match[1])) frame.function = match[1];
      return [frame];
    }).slice(0, 6);
  }
  function writeStartupDiagnostic(value) {
    const line = JSON.stringify(value) + '\n';
    if (Buffer.byteLength(line) <= 4096) {
      try { startupDiagnosticFs.writeSync(2, line); } catch { /* No alternate data/log sink. */ }
    }
  }
  function startupStep(phase) {
    startupPhase = phase;
    writeStartupDiagnostic({ kind: 'aglit-desktop-development-startup-phase-v1', phase });
  }
  function failStartup(error) {
    if (startupFailed) process.exit(1);
    startupFailed = true;
    let value = { kind: 'aglit-desktop-development-startup-failed-v1', phase: startupPhase, name: 'Error', message: 'Startup diagnostics could not read the thrown error', frames: [] };
    try {
      const name = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : 'Error';
      const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : Number.isSafeInteger(error?.code) ? String(error.code) : undefined;
      value = { kind: value.kind, phase: startupPhase, name, ...(code ? { code } : {}), message: startupMessage(typeof error === 'string' ? error : error?.message), frames: startupFrames(error?.stack) };
    } catch { /* Keep the closed fallback when the thrown object has hostile accessors. */ }
    writeStartupDiagnostic(value);
    try { require('electron').app.exit(1); } catch { /* Electron may not have initialized. */ }
    process.exit(1);
  }
  // Only an already admitted source process reaches these handlers. Capture
  // early imports before Electron can replace the exception with a GUI dialog.
  process.prependListener('uncaughtException', failStartup);
  process.prependListener('unhandledRejection', failStartup);
  startupStep('source-compile');
  // The signed shell reuses unpacked native dependencies. Pure JavaScript
  // dependencies such as ws remain in the original installed app's ASAR.
  // Derive both roots from the exact resource link checked by the sealed entry.
  const sourcePath = require('node:path');
  const originalModules = startupDiagnosticFs.realpathSync(sourcePath.join(process.resourcesPath, 'app.asar.unpacked/node_modules'));
  const originalResources = sourcePath.dirname(sourcePath.dirname(originalModules));
  const originalArchive = sourcePath.join(originalResources, 'app.asar');
  const archiveStat = require('original-fs').lstatSync(originalArchive);
  if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.uid !== descriptor.value.guestUid ||
      archiveStat.nlink !== 1 || (archiveStat.mode & 0o022) || require('original-fs').realpathSync(originalArchive) !== originalArchive) {
    throw Error('The original installed Desktop dependency archive is required');
  }
  process.env.NODE_PATH = [originalModules, sourcePath.join(originalArchive, 'node_modules')].join(sourcePath.delimiter);
  require('node:module').Module._initPaths();
}

module.exports = { installCustomerDevelopmentStartupDiagnostics };
