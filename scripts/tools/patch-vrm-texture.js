#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) {
      args[key.slice(2)] = true;
    } else {
      args[key.slice(2)] = value;
      i += 1;
    }
  }
  return args;
}

function parseTuple(input, count) {
  const parts = String(input).split(',').map((v) => Number.parseFloat(v));
  if (parts.length !== count || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Invalid tuple "${input}", expected ${count} numbers`);
  }
  return parts;
}

function extractImageFromVrm({ vrmPath, imageIndex, outPath }) {
  const glb = fs.readFileSync(vrmPath);
  if (glb.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error('Not a GLB/VRM file');
  }

  let offset = 12;
  let jsonChunk = null;
  let binChunk = null;
  while (offset < glb.length) {
    const len = glb.readUInt32LE(offset);
    offset += 4;
    const type = glb.readUInt32LE(offset);
    offset += 4;
    const data = glb.slice(offset, offset + len);
    offset += len;
    if (type === 0x4e4f534a) jsonChunk = data;
    if (type === 0x004e4942) binChunk = data;
  }

  if (!jsonChunk || !binChunk) throw new Error('Missing JSON or BIN chunk');
  const gltf = JSON.parse(jsonChunk.toString('utf8'));
  const img = gltf.images?.[imageIndex];
  if (!img || img.bufferView === undefined) {
    throw new Error(`Image index ${imageIndex} missing bufferView`);
  }
  const bv = gltf.bufferViews[img.bufferView];
  const data = binChunk.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  fs.writeFileSync(outPath, data);
}

function reembedImageIntoVrm({ vrmPath, imageIndex, imagePath, outPath }) {
  const glb = fs.readFileSync(vrmPath);
  if (glb.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error('Not a GLB/VRM file');
  }

  let offset = 12;
  let jsonChunk = null;
  let binChunk = null;
  while (offset < glb.length) {
    const len = glb.readUInt32LE(offset);
    offset += 4;
    const type = glb.readUInt32LE(offset);
    offset += 4;
    const data = glb.slice(offset, offset + len);
    offset += len;
    if (type === 0x4e4f534a) jsonChunk = data;
    if (type === 0x004e4942) binChunk = data;
  }

  if (!jsonChunk || !binChunk) throw new Error('Missing JSON or BIN chunk');
  const gltf = JSON.parse(jsonChunk.toString('utf8'));
  const images = gltf.images || [];
  const bufferViews = gltf.bufferViews || [];

  const image = images[imageIndex];
  if (!image || image.bufferView === undefined) {
    throw new Error(`Image index ${imageIndex} missing bufferView`);
  }

  const bvIndex = image.bufferView;
  const bv = bufferViews[bvIndex];
  if (!bv) throw new Error('BufferView not found');

  const oldOffset = bv.byteOffset || 0;
  const oldLength = bv.byteLength;
  const newData = fs.readFileSync(imagePath);

  const delta = newData.length - oldLength;
  const newBin = Buffer.concat([
    binChunk.slice(0, oldOffset),
    newData,
    binChunk.slice(oldOffset + oldLength),
  ]);

  bv.byteLength = newData.length;
  for (let i = 0; i < bufferViews.length; i += 1) {
    if (i === bvIndex) continue;
    const view = bufferViews[i];
    if (view.byteOffset !== undefined && view.byteOffset > oldOffset) {
      view.byteOffset += delta;
    }
  }

  gltf.bufferViews = bufferViews;

  let jsonText = JSON.stringify(gltf);
  const jsonPadding = (4 - (jsonText.length % 4)) % 4;
  jsonText += ' '.repeat(jsonPadding);
  const jsonBuffer = Buffer.from(jsonText, 'utf8');

  const binPadding = (4 - (newBin.length % 4)) % 4;
  const binBuffer = binPadding ? Buffer.concat([newBin, Buffer.alloc(binPadding)]) : newBin;

  const totalLength = 12 + 8 + jsonBuffer.length + 8 + binBuffer.length;
  const out = Buffer.alloc(totalLength);
  let writeOffset = 0;

  out.write('glTF', writeOffset, 4, 'ascii');
  writeOffset += 4;
  out.writeUInt32LE(2, writeOffset);
  writeOffset += 4;
  out.writeUInt32LE(totalLength, writeOffset);
  writeOffset += 4;

  out.writeUInt32LE(jsonBuffer.length, writeOffset);
  writeOffset += 4;
  out.writeUInt32LE(0x4e4f534a, writeOffset);
  writeOffset += 4;
  jsonBuffer.copy(out, writeOffset);
  writeOffset += jsonBuffer.length;

  out.writeUInt32LE(binBuffer.length, writeOffset);
  writeOffset += 4;
  out.writeUInt32LE(0x004e4942, writeOffset);
  writeOffset += 4;
  binBuffer.copy(out, writeOffset);
  writeOffset += binBuffer.length;

  fs.writeFileSync(outPath, out);
}

function ensureMagick() {
  try {
    execFileSync('magick', ['-version'], { stdio: 'ignore' });
  } catch (error) {
    throw new Error('ImageMagick `magick` not found on PATH.');
  }
}

// Default paths relative to project root
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_VRM = path.join(PROJECT_ROOT, 'packages/desktop-app/public/models/aglit.vrm');
const DEFAULT_LOGO = path.join(PROJECT_ROOT, 'packages/desktop-app/public/models/aglit-extract/star_logo.png');

// Default parameters for Aglit avatar (bunny removal + logo placement)
const DEFAULTS = {
  imageIndex: 7,
  coverCircle: [3086, 1183, 70],  // x, y, radius - covers the bunny
  fillColor: '#FDFAFB',           // sweater background color
  logoSize: 140,
  logoPos: [3016, 1113],          // x, y - centers logo over bunny area
};

function main() {
  const args = parseArgs(process.argv);
  const vrmPath = args.vrm || args.input || DEFAULT_VRM;

  if (args.help) {
    console.log('Usage: patch-vrm-texture.js [--vrm <file>] [options]');
    console.log('');
    console.log('Patches the Aglit VRM avatar texture to remove the bunny and add the Aglit logo.');
    console.log('Run without arguments to use defaults.');
    console.log('');
    console.log('Options:');
    console.log('  --vrm <file>         VRM file to patch (default: packages/desktop-app/public/models/aglit.vrm)');
    console.log('  --image-index <n>    Texture index to patch (default: 7)');
    console.log('  --cover-circle x,y,r Circle to cover bunny (default: 3086,1183,70)');
    console.log('  --fill-color <color> Fill color for cover circle (default: #FDFAFB)');
    console.log('  --logo <path>        Logo image path (default: star_logo.png)');
    console.log('  --logo-size <n>      Logo size in pixels (default: 140)');
    console.log('  --logo-pos x,y       Logo position (default: 3016,1113)');
    console.log('  --out <file>         Output file (default: overwrite input)');
    process.exit(0);
  }

  const imageIndex = Number.parseInt(args['image-index'] || String(DEFAULTS.imageIndex), 10);
  const workDir = args['workdir'] || path.join(path.dirname(vrmPath), 'aglit-extract');
  const fillColor = args['fill-color'] || DEFAULTS.fillColor;
  const coverCircle = args['cover-circle'] ? parseTuple(args['cover-circle'], 3) : DEFAULTS.coverCircle;
  const logoPath = args.logo ? path.resolve(args.logo) : DEFAULT_LOGO;
  const logoSize = Number.parseInt(args['logo-size'] || String(DEFAULTS.logoSize), 10);
  const logoPos = args['logo-pos'] ? parseTuple(args['logo-pos'], 2) : DEFAULTS.logoPos;
  const logoColor = args['logo-color'] || '#1a2a4d';
  const outPath = args.out ? path.resolve(args.out) : vrmPath;

  fs.mkdirSync(workDir, { recursive: true });
  const extractedPath = path.join(workDir, `image_${String(imageIndex).padStart(2, '0')}_current.png`);
  const fixedPath = path.join(workDir, `image_${String(imageIndex).padStart(2, '0')}_fixed.png`);

  extractImageFromVrm({ vrmPath, imageIndex, outPath: extractedPath });
  ensureMagick();

  const magickArgs = [extractedPath];
  if (coverCircle) {
    const [x, y, r] = coverCircle;
    magickArgs.push('-fill', fillColor, '-draw', `circle ${x},${y} ${x + r},${y}`);
  }

  let logoTmp = null;
  if (logoPath && logoPos) {
    // Check if logo is already the pre-made transparent star
    const isPreMadeLogo = logoPath.endsWith('star_logo.png');

    if (isPreMadeLogo) {
      // Use pre-made logo directly (already transparent with correct color)
      logoTmp = logoPath;
    } else {
      // Process logo: make white transparent and recolor black to logoColor
      logoTmp = path.join(workDir, 'logo_transparent.png');
      execFileSync('magick', [
        logoPath,
        '-fuzz',
        '2%',
        '-transparent',
        'white',
        '-fill',
        logoColor,
        '-opaque',
        'black',
        logoTmp,
      ]);
    }
    magickArgs.push('(');
    magickArgs.push(logoTmp, '-resize', `${logoSize}x${logoSize}`);
    magickArgs.push(')');
    const [lx, ly] = logoPos;
    magickArgs.push('-geometry', `+${Math.round(lx)}+${Math.round(ly)}`, '-composite');
  }

  magickArgs.push(fixedPath);
  execFileSync('magick', magickArgs, { stdio: 'inherit' });

  reembedImageIntoVrm({ vrmPath, imageIndex, imagePath: fixedPath, outPath });
  console.log(`Updated ${outPath}`);
}

main();
