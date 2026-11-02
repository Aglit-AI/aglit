'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');

async function generateTrayIcons(root = path.resolve(__dirname, '..')) {
  const size = 384;
  const {data, info} = await sharp(path.join(root, 'assets/icons/icon.png')).resize(size, size).removeAlpha().raw().toBuffer({resolveWithObject: true});
  const mask = Buffer.alloc(size * size * 4);
  for (let pixel = 0; pixel < size * size; pixel++) {
    const at = pixel * info.channels;
    mask[pixel * 4 + 3] = Math.max(0, Math.min(255, (245 - Math.min(data[at], data[at + 1], data[at + 2])) * 16));
  }
  const cutouts = await sharp(await fs.readFile(path.join(root, 'assets/icons/tray-cutouts.svg'))).resize(size, size).png().toBuffer();
  const hollow = await sharp(mask, {raw: {width: size, height: size, channels: 4}}).composite([{input: cutouts, blend: 'dest-out'}]).png().toBuffer();
  for (const [name, pixels] of [['aglit-trayTemplate.png', 22], ['aglit-trayTemplate@2x.png', 44]]) {
    await sharp(hollow).resize(pixels, pixels).png().toFile(path.join(root, 'packages/desktop-app/resources/assets/icons', name));
  }
}
module.exports = {generateTrayIcons};
if (require.main === module) generateTrayIcons().catch(error => {console.error(error); process.exitCode = 1;});
