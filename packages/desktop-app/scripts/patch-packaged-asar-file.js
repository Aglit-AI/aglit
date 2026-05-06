#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const asar = require('@electron/asar');

function parseArgs(argv) {
  const args = {
    appPath: path.resolve(process.cwd(), '../../release/mac-arm64/Aglit AI.app'),
    resourcesDir: null,
    archivePath: 'dist-electron/desktop-app/electron/main.js',
    sourceFile: null,
    syncUnpacked: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--app':
        args.appPath = path.resolve(argv[++i]);
        break;
      case '--resources-dir':
        args.resourcesDir = path.resolve(argv[++i]);
        break;
      case '--archive-path':
        args.archivePath = argv[++i];
        break;
      case '--source-file':
        args.sourceFile = path.resolve(argv[++i]);
        break;
      case '--sync-unpacked':
        args.syncUnpacked = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!args.sourceFile) {
    throw new Error('--source-file is required');
  }

  return args;
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function createArchiveReadStream(archivePath, headerSize, info) {
  if (!info.size || info.size <= 0) {
    return require('stream').Readable.from([]);
  }
  const start = 8 + headerSize + Number.parseInt(info.offset, 10);
  const end = start + info.size - 1;
  return fs.createReadStream(archivePath, { start, end });
}

function normalizeArchivePath(value) {
  return value.split(path.sep).join('/');
}

function makeStat(size, executable) {
  return {
    size,
    mode: executable ? 0o100755 : 0o100644,
  };
}

function walkArchive(header, basePath, visit) {
  const files = header?.files;
  if (!files || typeof files !== 'object') {
    return;
  }
  for (const [name, child] of Object.entries(files)) {
    const nextPath = basePath ? `${basePath}/${name}` : name;
    visit(nextPath, child);
    if (child && typeof child === 'object' && child.files) {
      walkArchive(child, nextPath, visit);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const resourcesDir = args.resourcesDir || path.join(args.appPath, 'Contents', 'Resources');
  const asarPath = path.join(resourcesDir, 'app.asar');
  const unpackedPath = path.join(resourcesDir, 'app.asar.unpacked', args.archivePath);

  if (!fs.existsSync(asarPath)) {
    throw new Error(`app.asar not found: ${asarPath}`);
  }
  if (!fs.existsSync(args.sourceFile)) {
    throw new Error(`Source file not found: ${args.sourceFile}`);
  }

  const archivePath = normalizeArchivePath(args.archivePath);
  const start = Date.now();
  const oldStat = fs.statSync(asarPath);
  const headerInfo = asar.getRawHeader(asarPath);
  const filesystem = new (require('@electron/asar/lib/filesystem').Filesystem)(asarPath);
  filesystem.setHeader(headerInfo.header, headerInfo.headerSize);

  let replacementInfo = null;
  try {
    replacementInfo = filesystem.getFile(archivePath);
  } catch (error) {
    if (!String(error?.message || '').includes('was not found in this archive')) {
      throw error;
    }
  }
  const replacementExists =
    replacementInfo &&
    typeof replacementInfo === 'object' &&
    !('files' in replacementInfo) &&
    !('link' in replacementInfo);
  if (
    replacementInfo &&
    (!replacementExists || 'files' in replacementInfo || 'link' in replacementInfo)
  ) {
    throw new Error(`Archive entry is not a regular file: ${archivePath}`);
  }

  const replacementStat = fs.statSync(args.sourceFile);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-asar-file-patch-'));
  const nextAsarPath = path.join(tempDir, 'app.asar');
  const streamEntries = [];

  walkArchive(headerInfo.header, '', (entryPath, info) => {
    if (info && typeof info === 'object' && info.files) {
      streamEntries.push({
        path: entryPath,
        type: 'directory',
        unpacked: info.unpacked === true,
      });
      return;
    }

    if (info && typeof info === 'object' && typeof info.link === 'string') {
      streamEntries.push({
        path: entryPath,
        type: 'link',
        unpacked: info.unpacked === true,
        stat: makeStat(0, false),
        symlink: info.link,
        streamGenerator: () => fs.createReadStream('/dev/null'),
      });
      return;
    }

    if (!info || typeof info !== 'object' || typeof info.size !== 'number') {
      return;
    }

    const isReplacement = replacementExists && normalizeArchivePath(entryPath) === archivePath;
    const executable = info.executable === true;
    streamEntries.push({
      path: entryPath,
      type: 'file',
      unpacked: info.unpacked === true,
      stat: makeStat(isReplacement ? replacementStat.size : info.size, executable),
      streamGenerator: () =>
        isReplacement
          ? fs.createReadStream(args.sourceFile)
          : info.unpacked === true
            ? fs.createReadStream(path.join(`${asarPath}.unpacked`, entryPath))
            : createArchiveReadStream(asarPath, headerInfo.headerSize, info),
    });
  });

  if (!replacementExists) {
    streamEntries.push({
      path: archivePath,
      type: 'file',
      unpacked: false,
      stat: makeStat(replacementStat.size, false),
      streamGenerator: () => fs.createReadStream(args.sourceFile),
    });
  }

  await asar.createPackageFromStreams(nextAsarPath, streamEntries);

  const backupPath = `${asarPath}.bak-file-patch`;
  fs.rmSync(backupPath, { force: true });
  fs.renameSync(asarPath, backupPath);
  fs.renameSync(nextAsarPath, asarPath);

  if (args.syncUnpacked) {
    fs.mkdirSync(path.dirname(unpackedPath), { recursive: true });
    fs.copyFileSync(args.sourceFile, unpackedPath);
  }

  const newStat = fs.statSync(asarPath);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(
    `Patched ${archivePath} in ${elapsed}s (${formatMb(oldStat.size)} -> ${formatMb(newStat.size)})`
  );
  console.log(`Backup: ${backupPath}`);

  fs.rmSync(tempDir, { recursive: true, force: true });
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
