#!/usr/bin/env node

/**
 * Reports bundle size for the packaged app and optionally fails when oversized.
 * Intended to run from the afterPack hook.
 */

const fs = require('fs');
const path = require('path');

const MB = 1024 * 1024;
// Increased from 1500 to accommodate Python venvs (whisper, etc.)
const DEFAULT_FAIL_THRESHOLD_MB = Number(process.env.AGLIT_BUNDLE_FAIL_MB || 2500);

function formatMB(bytes) {
  return `${(bytes / MB).toFixed(1)} MB`;
}

function dirSize(targetPath) {
  let total = 0;
  if (!fs.existsSync(targetPath)) {
    return 0;
  }
  const entries = fs.readdirSync(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(targetPath, entry.name);
    const stat = fs.statSync(full);
    if (entry.isDirectory()) {
      total += dirSize(full);
    } else {
      total += stat.size;
    }
  }
  return total;
}

// Read only the bounded ASAR index; do not extract or load application code.
function readAsarInventory(asarPath, onFile = () => {}) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const prefix = Buffer.alloc(16);
    if (fs.readSync(fd, prefix, 0, 16, 0) !== 16) throw Error('Truncated ASAR header');
    const headerBytes = prefix.readUInt32LE(12);
    if (headerBytes === 0 || headerBytes > 32 * 1024 * 1024) throw Error('Invalid ASAR header size');
    const header = Buffer.alloc(headerBytes);
    if (fs.readSync(fd, header, 0, headerBytes, 16) !== headerBytes) throw Error('Truncated ASAR index');
    const groups = new Map();
    function visit(files, prefix = '') {
      for (const [name, entry] of Object.entries(files)) {
        const filename = prefix + name;
        if (entry.files) visit(entry.files, filename + '/');
        else {
          onFile(filename);
          if (!entry.unpacked && Number.isSafeInteger(entry.size) && entry.size >= 0) {
            const parts = filename.split('/');
            const depth = parts[0] === 'node_modules' ? (parts[1]?.startsWith('@') ? 3 : 2) : 1;
            const group = parts.slice(0, depth).join('/');
            groups.set(group, (groups.get(group) || 0) + entry.size);
          }
        }
      }
    }
    visit(JSON.parse(header.toString('utf8')).files);
    return [...groups].sort((a, b) => b[1] - a[1]);
  } finally { fs.closeSync(fd); }
}

function assertDesktopPackageContents({ resourcesPath, platform, arch }) {
  const forbidden = filename => {
    const name = filename.replace(/\\/g, '/');
    const nativeBuild = platform === 'win32' &&
      /(^|\/)node_modules\/(?:@hurdlegroup\/robotjs|gl)\/build\/(.+)$/i.exec(name);
    const nativeBuildMetadata = nativeBuild && (
      /^Release\/obj(?:\/|$)/i.test(nativeBuild[2]) ||
      /\.(?:iobj|ipdb|obj|pdb|ilk|exp|lib|sln|gypi|tlog|lastbuildstate|vcxproj(?:\.(?:filters|user))?)$/i.test(nativeBuild[2]) ||
      /(^|\/)(?:Makefile|[^/]+\.mk)$/i.test(nativeBuild[2])
    );
    return /(^|\/)node_modules\/@github\/copilot(?:-[^/]+)?(?:\/|$)/.test(name) ||
      name.startsWith('dist-electron/desktop-app/scripts/vendor/@ffmpeg-installer/') ||
      (platform !== 'win32' && /^dist-electron\/desktop-app\/native\/.*\.(exe|dll)$/i.test(name)) ||
      nativeBuildMetadata ||
      /(^|\/)node_modules\/cytoscape-fcose\/demo\//.test(name);
  };
  const check = filename => {
    if (forbidden(filename)) throw Error(`Unnecessary packaged payload remains: ${filename}`);
  };
  const asarPath = path.join(resourcesPath, 'app.asar');
  if (fs.existsSync(asarPath)) readAsarInventory(asarPath, check);
  for (const layout of ['app.asar.unpacked', 'app']) {
    const root = path.join(resourcesPath, layout);
    if (!fs.existsSync(root)) continue;
    // Inspect only the known package/native roots, never device data or caches.
    const scope = path.join(root, 'node_modules', '@github');
    if (fs.existsSync(scope)) for (const name of fs.readdirSync(scope)) check(`node_modules/@github/${name}`);
    const vendor = 'dist-electron/desktop-app/scripts/vendor/@ffmpeg-installer/';
    if (fs.existsSync(path.join(root, vendor))) check(vendor);
    const demo = 'node_modules/cytoscape-fcose/demo/';
    if (fs.existsSync(path.join(root, demo))) check(demo);
    const native = 'dist-electron/desktop-app/native';
    const walk = relative => {
      if (!fs.existsSync(path.join(root, relative))) return;
      for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
        const filename = `${relative}/${entry.name}`;
        if (entry.isDirectory()) walk(filename); else check(filename);
      }
    };
    if (platform !== 'win32') walk(native);
    if (platform === 'win32') {
      for (const packageName of ['@hurdlegroup/robotjs', 'gl']) {
        walk(`node_modules/${packageName}/build`);
      }
    }
  }
  const targetArch = ({ 1: 'x64', 3: 'arm64', x64: 'x64', arm64: 'arm64' })[arch];
  if (targetArch) {
    const binary = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const relative = path.join('node_modules', '@ffmpeg-installer', `${platform}-${targetArch}`, binary);
    if (!['app.asar.unpacked', 'app'].some(layout => {
      const candidate = path.join(resourcesPath, layout, relative);
      const loader = path.join(resourcesPath, layout, 'node_modules', '@ffmpeg-installer', 'ffmpeg', 'index.js');
      const manifest = path.join(resourcesPath, layout, 'node_modules', '@ffmpeg-installer', `${platform}-${targetArch}`, 'package.json');
      return [candidate, loader, manifest].every(file => fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size > 0);
    })) throw Error('Canonical packaged FFmpeg binary is missing');
  }
}

function reportBundleSize({ appOutDir, productFilename }) {
  const appPath = path.join(appOutDir, `${productFilename}.app`);
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  const asarPath = path.join(resourcesPath, 'app.asar');
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked');

  const asarSize = fs.existsSync(asarPath) ? fs.statSync(asarPath).size : 0;
  const unpackedSize = dirSize(unpackedPath);
  const total = asarSize + unpackedSize;

  console.log(
    `📦 Bundle size: app.asar=${formatMB(asarSize)}, app.asar.unpacked=${formatMB(
      unpackedSize
    )}, total=${formatMB(total)}`
  );

  if (fs.existsSync(asarPath)) {
    console.log('📦 Largest packed application/dependency groups (excludes unpacked binaries):');
    for (const [name, bytes] of readAsarInventory(asarPath).slice(0, 12)) {
      console.log(`  ${name}: ${formatMB(bytes)}`);
    }
  }

  if (DEFAULT_FAIL_THRESHOLD_MB > 0 && total / MB > DEFAULT_FAIL_THRESHOLD_MB) {
    throw new Error(
      `Packaged app exceeds threshold (${formatMB(total)} > ${DEFAULT_FAIL_THRESHOLD_MB} MB). ` +
        `Adjust dependencies/asarUnpack or raise AGLIT_BUNDLE_FAIL_MB to proceed.`
    );
  }
}

module.exports = { reportBundleSize, readAsarInventory, assertDesktopPackageContents };
