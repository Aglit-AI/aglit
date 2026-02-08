#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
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

function parseGlb(glbBuffer) {
  if (glbBuffer.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error('Input is not a GLB/VRM file.');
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

  if (!jsonChunk || !binChunk) {
    throw new Error('Missing JSON or BIN chunk.');
  }

  return {
    gltf: JSON.parse(jsonChunk.toString('utf8')),
    binChunk,
  };
}

function writeGlb(gltf, binBuffer) {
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

  return out;
}

function replaceImageBuffer(gltf, binChunk, imageIndex, newImageBuffer, mimeType = 'image/png') {
  const image = gltf.images?.[imageIndex];
  if (!image || image.bufferView === undefined) {
    throw new Error(`Image index ${imageIndex} not found or does not use bufferView.`);
  }

  const viewIndex = image.bufferView;
  const view = gltf.bufferViews?.[viewIndex];
  if (!view) {
    throw new Error(`BufferView missing for image index ${imageIndex}.`);
  }

  const oldOffset = view.byteOffset || 0;
  const oldLength = view.byteLength;
  const delta = newImageBuffer.length - oldLength;

  const nextBin = Buffer.concat([
    binChunk.slice(0, oldOffset),
    newImageBuffer,
    binChunk.slice(oldOffset + oldLength),
  ]);

  view.byteLength = newImageBuffer.length;
  for (let i = 0; i < gltf.bufferViews.length; i += 1) {
    if (i === viewIndex) continue;
    const other = gltf.bufferViews[i];
    if (other.byteOffset !== undefined && other.byteOffset > oldOffset) {
      other.byteOffset += delta;
    }
  }

  if (gltf.buffers?.[0]) {
    gltf.buffers[0].byteLength = nextBin.length;
  }

  image.mimeType = mimeType;
  return nextBin;
}

function findBaseColorImageIndexByMaterialName(gltf, nameRegex) {
  const materials = gltf.materials || [];
  const textures = gltf.textures || [];
  for (let mi = 0; mi < materials.length; mi += 1) {
    const m = materials[mi];
    const name = String(m?.name || '');
    if (!nameRegex.test(name)) continue;
    const texIndex = m?.pbrMetallicRoughness?.baseColorTexture?.index;
    if (texIndex === undefined) continue;
    const tex = textures[texIndex];
    const imageIndex = tex?.source;
    if (imageIndex === undefined || imageIndex === null) continue;
    return imageIndex;
  }
  return null;
}

function findImageIndexByImageName(gltf, nameRegex) {
  const images = gltf.images || [];
  for (let i = 0; i < images.length; i += 1) {
    const name = String(images[i]?.name || '');
    if (nameRegex.test(name)) return i;
  }
  return null;
}

function main() {
  const args = parseArgs(process.argv);
  const projectRoot = path.resolve(__dirname, '..', '..');
  const defaultBase = path.join(projectRoot, 'packages/desktop-app/public/models/AvatarSample_C.vrm');
  const defaultSource = path.join('C:', 'Users', os.userInfo().username, 'Projects', 'ComfyUI', 'output', 'anime_blue_hair_boy_00001_.png');
  const defaultOut = path.join('C:', 'Users', os.userInfo().username, 'Downloads', 'avatar_projected_match.vrm');
  const defaultBlender = path.join('C:', 'Users', os.userInfo().username, 'Tools', 'Blender-4.2.9', 'blender-4.2.9-windows-x64', 'blender.exe');

  const baseVrm = path.resolve(args['base-vrm'] || defaultBase);
  const sourceImage = path.resolve(args['source-image'] || defaultSource);
  const outPath = path.resolve(args.out || defaultOut);
  const blenderPath = path.resolve(args.blender || defaultBlender);
  const strength = args.strength ? Number.parseFloat(args.strength) : 0.85;

  if (!fs.existsSync(baseVrm)) throw new Error(`Base VRM not found: ${baseVrm}`);
  if (!fs.existsSync(sourceImage)) throw new Error(`Source image not found: ${sourceImage}`);
  if (!fs.existsSync(blenderPath)) throw new Error(`Blender not found: ${blenderPath}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrm_project_'));
  const glbPath = path.join(tmpDir, 'base.glb');
  fs.copyFileSync(baseVrm, glbPath);

  const bakedDir = path.join(tmpDir, 'baked');
  fs.mkdirSync(bakedDir, { recursive: true });

  const bakeScript = path.join(projectRoot, 'scripts', 'tools', 'blender-bake-vrm-projection.py');

  execFileSync(blenderPath, [
    '--python-exit-code',
    '1',
    '-b',
    '-P',
    bakeScript,
    '--',
    '--glb',
    glbPath,
    '--ref',
    sourceImage,
    '--outdir',
    bakedDir,
    '--strength',
    String(strength),
  ], { stdio: 'inherit' });

  // Re-embed baked images back into the original VRM binary, preserving VRM extensions.
  const baseBuf = fs.readFileSync(baseVrm);
  const { gltf } = parseGlb(baseBuf);
  let { binChunk } = parseGlb(baseBuf);

  // Indices from material names.
  const faceIndex = findBaseColorImageIndexByMaterialName(gltf, /Face_00_SKIN/i);
  const hairIndex = findBaseColorImageIndexByMaterialName(gltf, /_HAIR\b/i);
  // Note: material names commonly contain underscores, and \b doesn't split on "_".
  const topsIndex = findBaseColorImageIndexByMaterialName(gltf, /Tops/i);
  const irisIndex = findBaseColorImageIndexByMaterialName(gltf, /EyeIris/i);
  const thumbIndex = findImageIndexByImageName(gltf, /Thumbnail/i);

  const updates = [];

  function tryEmbed(matNameRegex, targetIndex) {
    if (targetIndex === null) return;
    // The bake script writes files named exactly by Blender material name; we locate by regex.
    const bakedFiles = fs.readdirSync(bakedDir).filter((f) => f.toLowerCase().endsWith('.png'));
    const match = bakedFiles.find((f) => matNameRegex.test(f));
    if (!match) return;
    const p = path.join(bakedDir, match);
    const data = fs.readFileSync(p);
    binChunk = replaceImageBuffer(gltf, binChunk, targetIndex, data);
    updates.push(`${targetIndex}<=${match}`);
  }

  // Bake-driven updates.
  tryEmbed(/Face_00_SKIN/i, faceIndex);
  tryEmbed(/Hair_00_HAIR/i, hairIndex);
  tryEmbed(/Tops_01_CLOTH/i, topsIndex);

  // If we didn't bake iris (separate texture), leave it alone for now.
  if (irisIndex !== null) {
    updates.push(`iris=${irisIndex}(unchanged)`);
  }

  // Thumbnail: just set it to the reference image for UI.
  if (thumbIndex !== null) {
    const thumbData = fs.readFileSync(sourceImage);
    binChunk = replaceImageBuffer(gltf, binChunk, thumbIndex, thumbData);
    updates.push(`${thumbIndex}<=thumbnail_from_ref`);
  }

  const outGlb = writeGlb(gltf, binChunk);
  fs.writeFileSync(outPath, outGlb);

  console.log(`Created: ${outPath}`);
  console.log(`Embedded: ${updates.join(' ')}`);
  console.log(`Workdir: ${tmpDir}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
