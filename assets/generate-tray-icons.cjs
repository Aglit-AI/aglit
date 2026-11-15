'use strict';
const path = require('node:path');
const sharp = require('sharp');

async function generateTrayIcons(root = path.resolve(__dirname, '..')) {
  const glyph = path.join(root, 'packages/types/assets/branding/icon-transparent.png');
  for (const [name, pixels] of [['aglit-trayTemplate.png', 22], ['aglit-trayTemplate@2x.png', 44]]) {
    await sharp(glyph).resize(pixels, pixels).png()
      .toFile(path.join(root, 'packages/desktop-app/resources/assets/icons', name));
  }
}
module.exports = {generateTrayIcons};
if (require.main === module) generateTrayIcons().catch(error => {console.error(error); process.exitCode = 1;});
