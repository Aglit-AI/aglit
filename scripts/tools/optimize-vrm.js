#!/usr/bin/env node
/**
 * optimize-vrm.js
 *
 * Optimizes VRM files by resizing textures to reduce file size while preserving
 * all VRM extension data (humanoid, blendshapes, materials, etc).
 *
 * Usage:
 *   node scripts/optimize-vrm.js [--vrm <input>] [--out <output>] [--max-size 1024]
 *
 * Requirements:
 *   - ImageMagick (magick command)
 */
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

function ensureMagick() {
  try {
    execFileSync('magick', ['-version'], { stdio: 'ignore' });
  } catch (error) {
    throw new Error('ImageMagick `magick` not found on PATH. Install with: brew install imagemagick');
  }
}

function parseGlb(glbBuffer) {
  if (glbBuffer.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error('Not a GLB/VRM file');
  }

  let offset = 12;
  let jsonChunk = null;
  let binChunk = null;
  while (offset < glbBuffer.length) {
    const len = glbBuffer.readUInt32LE(offset);
    offset += 4;
    const type = glbBuffer.readUInt32LE(offset);
    offset += 4;
    const data = glbBuffer.slice(offset, offset + len);
    offset += len;
    if (type === 0x4e4f534a) jsonChunk = data;
    if (type === 0x004e4942) binChunk = data;
  }

  if (!jsonChunk || !binChunk) throw new Error('Missing JSON or BIN chunk');
  const gltf = JSON.parse(jsonChunk.toString('utf8'));

  return { gltf, binChunk };
}

function writeGlb(gltf, binBuffer, outPath) {
  let jsonText = JSON.stringify(gltf);
  const jsonPadding = (4 - (jsonText.length % 4)) % 4;
  jsonText += ' '.repeat(jsonPadding);
  const jsonBuffer = Buffer.from(jsonText, 'utf8');

  const binPadding = (4 - (binBuffer.length % 4)) % 4;
  const paddedBin = binPadding ? Buffer.concat([binBuffer, Buffer.alloc(binPadding)]) : binBuffer;

  const totalLength = 12 + 8 + jsonBuffer.length + 8 + paddedBin.length;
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

  out.writeUInt32LE(paddedBin.length, writeOffset);
  writeOffset += 4;
  out.writeUInt32LE(0x004e4942, writeOffset);
  writeOffset += 4;
  paddedBin.copy(out, writeOffset);

  fs.writeFileSync(outPath, out);
}

function getImageDimensions(imagePath) {
  try {
    const output = execFileSync('magick', ['identify', '-format', '%w %h', imagePath], {
      encoding: 'utf8',
    });
    const [width, height] = output.trim().split(' ').map(Number);
    return { width, height };
  } catch {
    return null;
  }
}

function resizeImage(inputPath, outputPath, maxSize, useJpeg = false) {
  const dims = getImageDimensions(inputPath);
  if (!dims) return false;

  const { width, height } = dims;
  const needsResize = width > maxSize || height > maxSize;

  if (!needsResize && !useJpeg) {
    // Already small enough and not converting format, just copy
    fs.copyFileSync(inputPath, outputPath);
    return false;
  }

  const args = [inputPath];

  if (needsResize) {
    args.push('-resize', `${maxSize}x${maxSize}>`);
  }

  // Use JPEG for better compression (lossy but much smaller)
  if (useJpeg) {
    args.push('-quality', '85');
  } else {
    args.push('-quality', '90');
  }

  args.push(outputPath);
  execFileSync('magick', args, { stdio: 'inherit' });

  return true;
}

function main() {
  const args = parseArgs(process.argv);

  if (args.help) {
    console.log('Usage: optimize-vrm.js [--vrm <input>] [--out <output>] [--max-size 1024]');
    console.log('');
    console.log('Optimizes VRM files by resizing textures while preserving VRM extension data.');
    console.log('');
    console.log('Options:');
    console.log('  --vrm <file>       Input VRM file (default: aglit.vrm)');
    console.log('  --out <file>       Output VRM file (default: <input>-optimized.vrm)');
    console.log('  --max-size <n>     Maximum texture dimension (default: 1024)');
    console.log('  --jpeg             Convert textures to JPEG for smaller file size');
    console.log('  --dry-run          Show what would be done without making changes');
    process.exit(0);
  }

  ensureMagick();

  const projectRoot = path.resolve(__dirname, '..', '..');
  const defaultVrm = path.join(projectRoot, 'packages/desktop-app/public/models/aglit.vrm');
  const vrmPath = args.vrm || defaultVrm;
  const maxSize = parseInt(args['max-size'] || '1024', 10);
  const useJpeg = args.jpeg === true;
  const dryRun = args['dry-run'] === true;

  const vrmDir = path.dirname(vrmPath);
  const vrmName = path.basename(vrmPath, '.vrm');
  const outPath = args.out || path.join(vrmDir, `${vrmName}-optimized.vrm`);
  const workDir = path.join(vrmDir, '.vrm-optimize-work');

  console.log(`Input: ${vrmPath}`);
  console.log(`Output: ${outPath}`);
  console.log(`Max texture size: ${maxSize}x${maxSize}`);
  console.log('');

  // Parse the VRM
  const glb = fs.readFileSync(vrmPath);
  const { gltf, binChunk } = parseGlb(glb);

  const images = gltf.images || [];
  const bufferViews = gltf.bufferViews || [];

  console.log(`Found ${images.length} images in VRM`);

  if (dryRun) {
    console.log('\n[DRY RUN] Would process these images:');
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      if (img.bufferView === undefined) continue;
      const bv = bufferViews[img.bufferView];
      console.log(`  Image ${i}: ${bv.byteLength} bytes, mimeType: ${img.mimeType || 'unknown'}`);
    }
    return;
  }

  // Create work directory
  fs.mkdirSync(workDir, { recursive: true });

  // Extract, resize, and reembed each image
  let newBinChunks = [];
  let currentOffset = 0;
  let totalSaved = 0;
  let resizedCount = 0;

  // First, collect all buffer view data (some may not be images)
  const bufferViewData = [];
  for (let i = 0; i < bufferViews.length; i++) {
    const bv = bufferViews[i];
    const data = binChunk.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    bufferViewData.push({ index: i, data, originalOffset: bv.byteOffset || 0 });
  }

  // Process images
  for (let imgIndex = 0; imgIndex < images.length; imgIndex++) {
    const img = images[imgIndex];
    if (img.bufferView === undefined) continue;

    const bvIndex = img.bufferView;
    const bvEntry = bufferViewData.find(e => e.index === bvIndex);
    if (!bvEntry) continue;

    const origExt = img.mimeType === 'image/png' ? 'png' : 'jpg';
    const outExt = useJpeg ? 'jpg' : origExt;
    const extractPath = path.join(workDir, `img_${imgIndex}.${origExt}`);
    const resizedPath = path.join(workDir, `img_${imgIndex}_resized.${outExt}`);

    // Write original image
    fs.writeFileSync(extractPath, bvEntry.data);

    // Get dimensions and decide if resize needed
    const dims = getImageDimensions(extractPath);
    const needsResize = dims && (dims.width > maxSize || dims.height > maxSize);
    const needsConvert = useJpeg && origExt === 'png';

    if (needsResize || needsConvert) {
      const action = needsResize ? `${dims.width}x${dims.height} -> max ${maxSize}` : 'converting';
      const format = needsConvert ? ' (-> JPEG)' : '';
      console.log(`  Image ${imgIndex}: ${action}${format}`);
      resizeImage(extractPath, resizedPath, maxSize, useJpeg);

      // Update mimeType if converted to JPEG
      if (needsConvert) {
        img.mimeType = 'image/jpeg';
      }

      const newData = fs.readFileSync(resizedPath);
      const saved = bvEntry.data.length - newData.length;
      totalSaved += saved;
      resizedCount++;

      console.log(`    Size: ${bvEntry.data.length} -> ${newData.length} bytes (saved ${saved} bytes)`);
      bvEntry.data = newData;
    } else if (dims) {
      console.log(`  Image ${imgIndex}: ${dims.width}x${dims.height} - OK, no resize needed`);
    }
  }

  // Rebuild binary chunk with new buffer view offsets
  let newBin = Buffer.alloc(0);
  for (let i = 0; i < bufferViewData.length; i++) {
    const entry = bufferViewData[i];
    const bv = bufferViews[entry.index];

    // Align to 4 bytes
    const padding = (4 - (newBin.length % 4)) % 4;
    if (padding > 0) {
      newBin = Buffer.concat([newBin, Buffer.alloc(padding)]);
    }

    bv.byteOffset = newBin.length;
    bv.byteLength = entry.data.length;
    newBin = Buffer.concat([newBin, entry.data]);
  }

  // Update buffer size
  if (gltf.buffers && gltf.buffers[0]) {
    gltf.buffers[0].byteLength = newBin.length;
  }

  // Write optimized VRM
  writeGlb(gltf, newBin, outPath);

  // Cleanup
  fs.rmSync(workDir, { recursive: true, force: true });

  const originalSize = glb.length;
  const newSize = fs.statSync(outPath).size;
  const reduction = ((originalSize - newSize) / originalSize * 100).toFixed(1);

  console.log('');
  console.log(`Resized ${resizedCount} images`);
  console.log(`Original: ${(originalSize / 1024 / 1024).toFixed(2)} MB`);
  console.log(`Optimized: ${(newSize / 1024 / 1024).toFixed(2)} MB`);
  console.log(`Reduction: ${reduction}% (saved ${((originalSize - newSize) / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`\nOutput written to: ${outPath}`);
}

main();
