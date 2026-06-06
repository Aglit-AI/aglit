#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const asar = require('@electron/asar');

function parseArgs(argv) {
  const args = {
    appPath: null,
    resourcesDir: null,
    archiveReplacements: [],
    unpackedReplacements: [],
    keepExtracted: false,
    allowSealedAppPatch: false,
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
      case '--source-dist':
        args.archiveReplacements.push({
          target: path.join('dist-electron', 'desktop-app'),
          source: path.resolve(argv[++i]),
        });
        break;
      case '--target-subtree':
        if (args.archiveReplacements.length === 0) {
          throw new Error('--target-subtree requires --source-dist');
        }
        args.archiveReplacements[args.archiveReplacements.length - 1].target = argv[++i];
        break;
      case '--replace-archive': {
        const mapping = argv[++i];
        const eq = mapping.indexOf('=');
        if (eq <= 0 || eq === mapping.length - 1) {
          throw new Error(`Invalid --replace-archive mapping: ${mapping}`);
        }
        args.archiveReplacements.push({
          target: mapping.slice(0, eq),
          source: path.resolve(mapping.slice(eq + 1)),
        });
        break;
      }
      case '--replace-unpacked': {
        const mapping = argv[++i];
        const eq = mapping.indexOf('=');
        if (eq <= 0 || eq === mapping.length - 1) {
          throw new Error(`Invalid --replace-unpacked mapping: ${mapping}`);
        }
        args.unpackedReplacements.push({
          target: mapping.slice(0, eq),
          source: path.resolve(mapping.slice(eq + 1)),
        });
        break;
      }
      case '--keep-extracted':
        args.keepExtracted = true;
        break;
      case '--allow-sealed-app-patch':
        args.allowSealedAppPatch = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isUnderApplications(filePath) {
  if (!filePath || process.platform !== 'darwin') {
    return false;
  }
  const resolved = path.resolve(filePath);
  const applicationsRoot = path.resolve('/Applications');
  return resolved === applicationsRoot || resolved.startsWith(applicationsRoot + path.sep);
}

function assertSafePatchTarget(args) {
  if (
    args.allowSealedAppPatch ||
    (process.env.AGLIT_ALLOW_SEALED_APP_PATCH || '').trim() === '1'
  ) {
    return;
  }
  const unsafeTarget = [args.appPath, args.resourcesDir].filter(Boolean).find(isUnderApplications);
  if (unsafeTarget) {
    throw new Error(
      'Refusing to patch sealed installed app resources under /Applications: ' +
        unsafeTarget +
        '. Use the managed full-bundle deploy path, or pass --allow-sealed-app-patch only for emergency manual repair.'
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.appPath && !args.resourcesDir) {
    args.appPath = path.resolve(process.cwd(), '../../release/mac-arm64/Aglit AI.app');
  }
  if (args.appPath && !args.resourcesDir) {
    args.resourcesDir = path.join(args.appPath, 'Contents', 'Resources');
  }
  const resourcesDir = args.resourcesDir;
  const asarPath = path.join(resourcesDir, 'app.asar');
  assertSafePatchTarget(args);

  if (args.appPath && !fs.existsSync(args.appPath)) {
    throw new Error(`App bundle not found: ${args.appPath}`);
  }
  if (!fs.existsSync(resourcesDir)) {
    throw new Error(`Resources directory not found: ${resourcesDir}`);
  }
  if (!fs.existsSync(asarPath)) {
    throw new Error(`app.asar not found: ${asarPath}`);
  }
  if (args.archiveReplacements.length === 0) {
    throw new Error('At least one archive replacement is required.');
  }
  for (const replacement of [...args.archiveReplacements, ...args.unpackedReplacements]) {
    if (!fs.existsSync(replacement.source)) {
      throw new Error(`Source path not found: ${replacement.source}`);
    }
  }

  const start = Date.now();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-asar-delta-'));
  const extractDir = path.join(tempRoot, 'extract');
  const nextAsarPath = path.join(tempRoot, 'app.asar');

  console.log(`Extracting ${asarPath}...`);
  asar.extractAll(asarPath, extractDir);

  for (const replacement of args.archiveReplacements) {
    const targetExtractPath = path.join(extractDir, replacement.target);
    console.log(`Replacing archive subtree ${replacement.target} from ${replacement.source}...`);
    fs.rmSync(targetExtractPath, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(targetExtractPath), { recursive: true });
    fs.cpSync(replacement.source, targetExtractPath, { recursive: true });
  }

  console.log('Repacking app.asar...');
  await asar.createPackage(extractDir, nextAsarPath);

  const backupPath = `${asarPath}.bak-pre-delta`;
  fs.rmSync(backupPath, { force: true });
  fs.renameSync(asarPath, backupPath);
  fs.renameSync(nextAsarPath, asarPath);

  for (const replacement of args.unpackedReplacements) {
    const unpackedTargetPath = path.join(resourcesDir, 'app.asar.unpacked', replacement.target);
    if (fs.existsSync(unpackedTargetPath)) {
      fs.rmSync(unpackedTargetPath, { recursive: true, force: true });
    }
    fs.mkdirSync(path.dirname(unpackedTargetPath), { recursive: true });
    fs.cpSync(replacement.source, unpackedTargetPath, { recursive: true });
    console.log(`Synced unpacked subtree ${replacement.target}: ${unpackedTargetPath}`);
  }

  const oldSize = fs.statSync(backupPath).size;
  const newSize = fs.statSync(asarPath).size;
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  console.log(`Updated app.asar in ${elapsed}s (${formatMb(oldSize)} -> ${formatMb(newSize)})`);
  console.log(`Backup: ${backupPath}`);

  if (args.keepExtracted) {
    console.log(`Extracted tree preserved at: ${extractDir}`);
    return;
  }

  fs.rmSync(tempRoot, { recursive: true, force: true });
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
