'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const samePath = (left, right) => process.platform === 'win32'
  ? left.toLowerCase() === right.toLowerCase() : left === right;
const matches = (current, before) => current.isFile() && current.dev === before.dev &&
  current.ino === before.ino && current.size === before.size && current.mtimeMs === before.mtimeMs &&
  current.nlink === before.nlink;

/** Inspect only the exact customer EXE and public manifest. No upload or native execution. */
async function inspectCustomerWindowsRelease(options) {
  const allowed = ['releaseDir', 'sourceCommit', 'version', 'installerSha256', 'allowUnsignedWindows'];
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(name => !allowed.includes(name)) || options.allowUnsignedWindows !== true ||
      typeof options.releaseDir !== 'string' || !path.isAbsolute(options.releaseDir) ||
      typeof options.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(options.sourceCommit) ||
      typeof options.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(options.version) ||
      typeof options.installerSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(options.installerSha256))
    throw new Error('Reviewed Windows source, version, installer checksum and explicit unsigned policy required');
  const directory = path.resolve(options.releaseDir);
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
      !samePath(fs.realpathSync(directory), directory)) throw new Error('Canonical customer release directory required');
  const opened = [];
  const open = (name, limit) => {
    const file = path.join(directory, name);
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 ||
        before.size > limit || !samePath(fs.realpathSync(file), file)) throw new Error('Confined customer asset required');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    opened.push(fd);
    if (!matches(fs.fstatSync(fd), before)) throw new Error('Customer asset changed before verification');
    return { name, file, fd, before };
  };
  try {
    const manifestFile = open('customer-installer-windows.json', 16384);
    const manifestBytes = Buffer.alloc(manifestFile.before.size);
    if (fs.readSync(manifestFile.fd, manifestBytes, 0, manifestBytes.length, 0) !== manifestBytes.length)
      throw new Error('Customer manifest changed during verification');
    const manifest = Object.freeze(require('./customer-windows-signature.cjs').parseWindowsInstallerManifest(JSON.parse(manifestBytes.toString('utf8'))));
    if(manifest.signed!==false)throw Error('Legacy unsigned publication does not admit signed host packages');
    const fileName = `Aglit.Customer-${options.version}-windows-x64.exe`;
    if (manifest.sourceCommit !== options.sourceCommit || manifest.version !== options.version ||
        manifest.fileName !== fileName || manifest.sha256 !== options.installerSha256)
      throw new Error('Windows customer release does not match the reviewed native candidate');
    const installer = open(fileName, 64 * 1024 * 1024 * 128);
    if (installer.before.size !== manifest.size) throw new Error('Windows installer size mismatch');
    const magic = Buffer.alloc(2);
    if (fs.readSync(installer.fd, magic, 0, 2, 0) !== 2 || magic.toString('ascii') !== 'MZ')
      throw new Error('Actual Windows executable installer required');
    const digest = crypto.createHash('sha256');
    for await (const bytes of fs.createReadStream(installer.file, { fd: installer.fd, autoClose: false, start: 0 }))
      digest.update(bytes);
    if (digest.digest('hex') !== manifest.sha256) throw new Error('Windows installer checksum mismatch');
    const files = [
      { ...installer, sha256: manifest.sha256, contentType: 'application/vnd.microsoft.portable-executable' },
      { ...manifestFile, sha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'), contentType: 'application/json' },
    ];
    const assertUnchanged = () => {
      const currentDirectory = fs.lstatSync(directory);
      if (!currentDirectory.isDirectory() || currentDirectory.isSymbolicLink() ||
          currentDirectory.dev !== directoryStat.dev || currentDirectory.ino !== directoryStat.ino ||
          !samePath(fs.realpathSync(directory), directory)) throw new Error('Customer release directory changed');
      for (const file of files) {
        const current = fs.lstatSync(file.file);
        if (current.isSymbolicLink() || !matches(current, file.before) ||
            !matches(fs.fstatSync(file.fd), file.before) || !samePath(fs.realpathSync(file.file), file.file))
          throw new Error('Customer release asset changed');
      }
    };
    assertUnchanged();
    return { manifest, files, assertUnchanged, close() { for (const fd of opened.splice(0)) fs.closeSync(fd); } };
  } catch (error) {
    for (const fd of opened.splice(0)) fs.closeSync(fd);
    throw error;
  }
}

module.exports = { inspectCustomerWindowsRelease };
