#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// Windows preserves the cutout alpha; other platform artwork keeps its own source.
async function generateWindowsIcons(root, sharp) {
  const source = path.join(root, 'assets/icons/windows-icon.png');
  const sizes = [16, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map(size => sharp(source).resize(size, size).png().toBuffer()));
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((bytes, index) => {
    const entry = 6 + index * 16, size = sizes[index];
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(bytes.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
  });
  const ico = Buffer.concat([directory, ...images]);
  for (const file of ['assets/icons/icon.ico', 'packages/desktop-app/resources/assets/icons/icon.ico',
    'packages/pipeline-app/workspaces/aglit/assets/company-logo.ico']) {
    await fs.writeFile(path.join(root, file), ico);
  }
  for (const [file, size] of [
    ['assets/icons/windows-icon-256x256.png', 256],
    ['assets/icons/windows-store-listing.png', 300],
    ['packages/desktop-app/resources/assets/icons/icon-32x32.png', 32],
  ]) await sharp(source).resize(size, size).png().toFile(path.join(root, file));
}
if (require.main === module) generateWindowsIcons(path.resolve(__dirname, '..'), require('sharp'))
  .then(() => console.log('Generated transparent Windows ICO, Store and tray assets.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { generateWindowsIcons };
