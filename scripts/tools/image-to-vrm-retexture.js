#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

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

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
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

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, out);
}

function getImageBuffer(gltf, binChunk, imageIndex) {
  const image = gltf.images?.[imageIndex];
  if (!image || image.bufferView === undefined) {
    throw new Error(`Image index ${imageIndex} not found or does not use bufferView.`);
  }
  const view = gltf.bufferViews?.[image.bufferView];
  if (!view) {
    throw new Error(`BufferView missing for image index ${imageIndex}.`);
  }
  const byteOffset = view.byteOffset || 0;
  const byteLength = view.byteLength;
  return binChunk.slice(byteOffset, byteOffset + byteLength);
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

function samplePaletteFromSource(raw, width, height) {
  let hairR = 0;
  let hairG = 0;
  let hairB = 0;
  let hairW = 0;

  let shirtR = 0;
  let shirtG = 0;
  let shirtB = 0;
  let shirtW = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const r = raw[idx];
      const g = raw[idx + 1];
      const b = raw[idx + 2];
      const a = raw[idx + 3] / 255;
      if (a < 0.2) continue;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
      const lum = (r + g + b) / 3; // 0-255

      const topHalf = y < height * 0.58;
      // Bias towards stronger blue pixels, and ignore very bright near-white highlights.
      const blueHairLike = topHalf && b > r + 20 && b > g + 14 && sat > 0.10 && lum < 230;
      if (blueHairLike) {
        const w = (b - Math.max(r, g) + 1) * (0.8 + sat) * a;
        hairR += r * w;
        hairG += g * w;
        hairB += b * w;
        hairW += w;
      }

      const lowerHalf = y > height * 0.5;
      const shirtLike = lowerHalf && sat < 0.10 && lum > 155;
      if (shirtLike) {
        const w = (lum / 255) * a;
        shirtR += r * w;
        shirtG += g * w;
        shirtB += b * w;
        shirtW += w;
      }
    }
  }

  function boostBlue(rgb) {
    // Cheap "make it feel more anime-blue" without dragging shadows too dark.
    const [r, g, b] = rgb.map((v) => v / 255);
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const l = (maxC + minC) / 2;
    const d = maxC - minC;
    let s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    // Increase saturation and slightly lift lightness.
    s = Math.min(1, s * 1.35 + 0.05);
    const l2 = Math.min(0.78, l * 1.05 + 0.02);
    // Convert HSL back to RGB by mixing towards the dominant channel.
    // This isn't a perfect conversion, but it's stable and fast.
    const t = s;
    const base = [r, g, b].map((c) => c * (1 - t) + (c === maxC ? 1.0 : 0.0) * t);
    const lift = l2 / (l || 1e-6);
    return base.map((c) => clampByte(c * 255 * lift));
  }

  const hair = hairW > 0
    ? [hairR / hairW, hairG / hairW, hairB / hairW]
    : [95, 145, 220];
  const shirt = shirtW > 0
    ? [shirtR / shirtW, shirtG / shirtW, shirtB / shirtW]
    : [235, 238, 244];

  return {
    hair: boostBlue(hair.map(clampByte)),
    // Keep shirt closer to white, since many avatars have dark clothing by default.
    shirt: shirt.map((v) => clampByte(Math.max(v, 235))),
  };
}

function inRect(x, y, rect) {
  return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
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

async function tintTexturePreserveLuma(imageBuffer, targetRgb, { alphaMin = 1, strength = 1.0 } = {}) {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < alphaMin) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

    const shade = 0.25 + lum * 1.05;
    const tr = clampByte(targetRgb[0] * shade);
    const tg = clampByte(targetRgb[1] * shade);
    const tb = clampByte(targetRgb[2] * shade);

    data[i] = clampByte(r * (1 - strength) + tr * strength);
    data[i + 1] = clampByte(g * (1 - strength) + tg * strength);
    data[i + 2] = clampByte(b * (1 - strength) + tb * strength);
  }

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function tintEyeIrisTexture(imageBuffer, irisRgb) {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 10) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    const lum = (r + g + b) / 765;

    if (lum > 0.92 && sat < 0.08) continue;

    const strength = 0.55 + sat * 0.25;
    const shade = 0.35 + lum * 0.95;
    const tr = clampByte(irisRgb[0] * shade);
    const tg = clampByte(irisRgb[1] * shade);
    const tb = clampByte(irisRgb[2] * shade);

    data[i] = clampByte(r * (1 - strength) + tr * strength);
    data[i + 1] = clampByte(g * (1 - strength) + tg * strength);
    data[i + 2] = clampByte(b * (1 - strength) + tb * strength);
  }

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function recolorBodyTexture(imageBuffer, palette) {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const scale = width / 1024;

  const hairFront = { x0: 760 * scale, x1: 960 * scale, y0: 510 * scale, y1: 775 * scale };
  const hairBack = { x0: 20 * scale, x1: 745 * scale, y0: 800 * scale, y1: 1015 * scale };
  const shirtRect = { x0: 490 * scale, x1: 1023 * scale, y0: 0, y1: 510 * scale };
  const shoeRect = { x0: 800 * scale, x1: 1023 * scale, y0: 870 * scale, y1: 1023 * scale };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a === 0) continue;

      const lum = (r + g + b) / 765;
      const inHair = inRect(x, y, hairFront) || inRect(x, y, hairBack);

      if (inHair) {
        const shade = 0.35 + lum * 0.95;
        data[idx] = clampByte(palette.hair[0] * shade);
        data[idx + 1] = clampByte(palette.hair[1] * shade);
        data[idx + 2] = clampByte(palette.hair[2] * shade);
        continue;
      }

      if (inRect(x, y, shirtRect)) {
        const shade = 0.52 + lum * 0.58;
        data[idx] = clampByte(palette.shirt[0] * shade);
        data[idx + 1] = clampByte(palette.shirt[1] * shade);
        data[idx + 2] = clampByte(palette.shirt[2] * shade);
        continue;
      }

      if (inRect(x, y, shoeRect)) {
        const shade = 0.3 + lum * 0.6;
        data[idx] = clampByte(palette.hair[0] * 0.7 * shade);
        data[idx + 1] = clampByte(palette.hair[1] * 0.7 * shade);
        data[idx + 2] = clampByte(palette.hair[2] * 0.7 * shade);
      }
    }
  }

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function tintFaceTextureEyes(imageBuffer, eyeColor) {
  const { data, info } = await sharp(imageBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const scale = width / 4096;

  // Approximate eye atlas regions for this avatar texture layout.
  const eyeRects = [
    { x0: 1310 * scale, x1: 1570 * scale, y0: 1030 * scale, y1: 1230 * scale },
    { x0: 1650 * scale, x1: 1900 * scale, y0: 1030 * scale, y1: 1230 * scale },
  ];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!eyeRects.some((rect) => inRect(x, y, rect))) continue;
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a < 10) continue;

      const lum = (r + g + b) / 765;
      const blend = 0.35;
      data[idx] = clampByte(r * (1 - blend) + eyeColor[0] * blend * (0.8 + lum * 0.4));
      data[idx + 1] = clampByte(g * (1 - blend) + eyeColor[1] * blend * (0.8 + lum * 0.4));
      data[idx + 2] = clampByte(b * (1 - blend) + eyeColor[2] * blend * (0.8 + lum * 0.4));
    }
  }

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function main() {
  const args = parseArgs(process.argv);
  const projectRoot = path.resolve(__dirname, '..', '..');
  const defaultBase = path.join(projectRoot, 'packages/desktop-app/public/models/aglit-pre-edit-backup.vrm');
  const defaultAltBase = path.join(projectRoot, 'packages/desktop-app/public/models/AvatarSample_C.vrm');
  const defaultSource = path.join('C:', 'Users', os.userInfo().username, 'Projects', 'ComfyUI', 'output', 'anime_blue_hair_boy_00001_.png');
  const defaultOut = path.join('C:', 'Users', os.userInfo().username, 'Downloads', 'anime_blue_hair_boy_avatar_experiment.vrm');

  if (args.help) {
    console.log('Usage: node scripts/tools/image-to-vrm-retexture.js [options]');
    console.log('');
    console.log('Options:');
    console.log('  --base-vrm <file>      Base rigged VRM (default: aglit-pre-edit-backup.vrm)');
    console.log('  --source-image <file>  Reference character image');
    console.log('  --out <file>           Output VRM path');
    process.exit(0);
  }

  const baseVrm = path.resolve(args['base-vrm'] || defaultAltBase || defaultBase);
  const sourceImagePath = path.resolve(args['source-image'] || defaultSource);
  const outPath = path.resolve(args.out || defaultOut);

  if (!fs.existsSync(baseVrm)) {
    throw new Error(`Base VRM not found: ${baseVrm}`);
  }
  if (!fs.existsSync(sourceImagePath)) {
    throw new Error(`Source image not found: ${sourceImagePath}`);
  }

  const sourceRaw = await sharp(sourceImagePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const palette = samplePaletteFromSource(sourceRaw.data, sourceRaw.info.width, sourceRaw.info.height);
  const eyeColor = [
    clampByte(palette.hair[0] * 0.95),
    clampByte(palette.hair[1] * 1.0),
    clampByte(Math.min(255, palette.hair[2] * 1.05)),
  ];

  const glb = fs.readFileSync(baseVrm);
  const { gltf } = parseGlb(glb);
  let { binChunk } = parseGlb(glb);

  const hairIndex = findBaseColorImageIndexByMaterialName(gltf, /_HAIR\b/i);
  const irisIndex = findBaseColorImageIndexByMaterialName(gltf, /EyeIris/i);
  // Note: material names commonly contain underscores, and \b doesn't split on "_".
  const topsIndex = findBaseColorImageIndexByMaterialName(gltf, /Tops/i);
  const thumbIndex = findImageIndexByImageName(gltf, /Thumbnail/i);

  const changed = [];

  if (hairIndex !== null) {
    const tex = getImageBuffer(gltf, binChunk, hairIndex);
    const out = await tintTexturePreserveLuma(tex, palette.hair, { strength: 0.9 });
    binChunk = replaceImageBuffer(gltf, binChunk, hairIndex, out);
    changed.push(`hair=${hairIndex}`);
  }

  if (irisIndex !== null) {
    const tex = getImageBuffer(gltf, binChunk, irisIndex);
    const out = await tintEyeIrisTexture(tex, eyeColor);
    binChunk = replaceImageBuffer(gltf, binChunk, irisIndex, out);
    changed.push(`iris=${irisIndex}`);
  }

  if (topsIndex !== null) {
    const tex = getImageBuffer(gltf, binChunk, topsIndex);
    const out = await tintTexturePreserveLuma(tex, palette.shirt, { strength: 0.75 });
    binChunk = replaceImageBuffer(gltf, binChunk, topsIndex, out);
    changed.push(`tops=${topsIndex}`);
  }

  const thumbTargetIndex = thumbIndex ?? 12;
  const thumbTexture = getImageBuffer(gltf, binChunk, thumbTargetIndex);
  const thumbMeta = await sharp(thumbTexture).metadata();
  const recoloredThumb = await sharp(sourceImagePath)
    .resize({
      width: thumbMeta.width || 1024,
      height: thumbMeta.height || 1024,
      fit: 'cover',
      position: 'attention',
    })
    .png()
    .toBuffer();
  binChunk = replaceImageBuffer(gltf, binChunk, thumbTargetIndex, recoloredThumb);
  changed.push(`thumb=${thumbTargetIndex}`);

  // Legacy fallback (Lucas atlas) if nothing was detected/changed besides thumbnail.
  if (changed.length <= 1) {
    const bodyTexture = getImageBuffer(gltf, binChunk, 7);
    const faceTexture = getImageBuffer(gltf, binChunk, 0);

    const recoloredBody = await recolorBodyTexture(bodyTexture, palette);
    const recoloredFace = await tintFaceTextureEyes(faceTexture, eyeColor);

    binChunk = replaceImageBuffer(gltf, binChunk, 7, recoloredBody);
    binChunk = replaceImageBuffer(gltf, binChunk, 0, recoloredFace);
    changed.push('legacy_body=7', 'legacy_face=0');
  }

  writeGlb(gltf, binChunk, outPath);
  console.log(`Created: ${outPath}`);
  console.log(`Palette hair=${palette.hair.join(',')} shirt=${palette.shirt.join(',')} eye=${eyeColor.join(',')}`);
  console.log(`Updated indices: ${changed.join(' ')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
