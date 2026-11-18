#!/usr/bin/env node
// Run on macOS: node assets/generate-icons.js. icon.svg is the editable master.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');
const { generateWindowsIcons } = require('./generate-windows-icons.cjs');
const { generateTrayIcons } = require('./generate-tray-icons.cjs');
const { environmentAppIcon } = require('../packages/mobile-app/scripts/environment-app-icon.cjs');
const root = path.resolve(__dirname, '..');
const source = path.join(__dirname, 'icons/icon.png');
const glyphSource = path.join(root, 'packages/types/assets/branding/icon-transparent.png');
const surfaceMark = source;
const surfaceDirectories = ['packages/desktop-app/public', 'packages/web-app/public', 'packages/web-app/public-store'];
const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
async function png(file, size, input = source) {
  await sharp(input).resize(size, size).png().toFile(path.join(root, file));
}
// ICO directories contain real, individually sized PNG entries, including 256px.
async function ico(file, input = source) {
  const iconSizes = sizes.filter(size => size <= 256);
  const images = await Promise.all(iconSizes.map(size => sharp(input).resize(size, size).png().toBuffer()));
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((bytes, index) => {
    const entry = 6 + index * 16, size = iconSizes[index];
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(bytes.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
  });
  await fs.writeFile(path.join(root, file), Buffer.concat([directory, ...images]));
}
async function icns(input = source, target = 'icon.icns') {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-icon-'));
  const iconset = path.join(temporary, 'icon.iconset');
  try {
    await fs.mkdir(iconset);
    for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
      await sharp(input).resize(size * scale, size * scale).png()
        .toFile(path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`));
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(__dirname, 'icons', target)]);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
async function generateBrowserIcons() {
  for (const directory of surfaceDirectories) {
    await png(directory + '/logo-icon.png', 512, surfaceMark);
    await png(directory + '/favicon.png', 64, surfaceMark);
  }
  await ico('packages/web-app/public/favicon.ico', surfaceMark);
}

async function generateSurfaceIcons() {
  await generateBrowserIcons();
  for (const directory of surfaceDirectories) {
    await png(directory + '/logo.png', 512);
    if (!directory.endsWith('public-store')) await png(directory + '/logo-icon-white.png', 512);
  }
  await png('packages/mobile-app/assets/icon-trimmed.png', 1024);
  for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    const splash = `packages/mobile-app/android/app/src/main/res/drawable-${density}/splashscreen_logo.png`;
    const { width } = await sharp(path.join(root, splash)).metadata();
    await png(splash, width);
  }
}
async function syncSharedBranding(notificationIcon) {
  const branding = path.join(root, 'packages/types/assets/branding');
  const generated = path.join(branding, 'generated');
  await fs.copyFile(source, path.join(branding, 'icon-source.png'));
  for (const size of sizes) {
    const name = `icon-${size}x${size}.png`;
    await fs.copyFile(path.join(root, 'assets/icons', name), path.join(generated, name));
  }
  for (const name of ['icon-square-app.png', 'icon-square.png']) {
    await fs.copyFile(source, path.join(generated, name));
  }
  for (const name of ['icon-mark.png', 'icon-trimmed.png', 'icon-square-transparent.png']) {
    await fs.copyFile(glyphSource, path.join(generated, name));
  }
  await png('packages/types/assets/branding/generated/logo-512x512.png', 512);
  await png('packages/types/assets/branding/generated/tray-temp.png', 22, glyphSource);
  await fs.writeFile(path.join(generated, 'icon-mask.png'), notificationIcon);
}
async function main() {
  if (process.platform !== 'darwin') throw new Error('macOS iconutil is required to regenerate the complete icon set');
  const artwork = await fs.readFile(path.join(__dirname, 'icons/icon.svg'), 'utf8');
  await sharp(Buffer.from(artwork)).png().toFile(source);
  // Template/status icons use the same chevron in a single OS-tinted color.
  const mark = artwork.match(/<g id="mark"[\s\S]*?<\/g>/)[0].replace('fill="#fff"', 'fill="#000"');
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${mark}</svg>`))
    .png().toFile(glyphSource);
  await fs.copyFile(source, path.join(root, 'packages/types/assets/branding/surface-laptop.png'));
  for (const size of sizes) await png(`assets/icons/icon-${size}x${size}.png`, size);
  await png('assets/icons/icon.ico.png', 256);
  await png('assets/icons/linux-icon.png', 512);
  await generateWindowsIcons(root, sharp);
  await icns();
  for (const environment of ['dev', 'staging']) {
    const icon = await environmentAppIcon(sharp, source, environment);
    await fs.writeFile(path.join(__dirname, 'icons', `icon-${environment}.png`), icon);
    await icns(icon, `icon-${environment}.icns`);
    await ico(`assets/icons/icon-${environment}.ico`, icon);
  }
  await generateSurfaceIcons();
  for (const size of [16, 32, 48, 128]) await png(`packages/chrome-extension/icons/icon-${size}x${size}.png`, size);
  await png('packages/mobile-app/assets/icon.png', 1024);
  // iOS and Android adaptive launchers apply their own corner masks.
  const opaqueIcon = await sharp(source).flatten({ background: '#000000' }).removeAlpha().png().toBuffer();
  for (const file of [
    'packages/mobile-app/assets/icon-ios.png',
    'packages/mobile-app/ios/AglitAI/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png',
  ]) {
    await fs.writeFile(path.join(root, file), opaqueIcon);
  }
  await sharp(opaqueIcon).resize(684, 684).extend({
    top: 170, bottom: 170, left: 170, right: 170, background: '#000000',
  }).png().toFile(path.join(root, 'packages/mobile-app/assets/adaptive-icon.png'));
  for (const [density, scale] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
    const directory = path.join(root, `packages/mobile-app/android/app/src/main/res/mipmap-${density}`);
    await sharp(source).resize(48 * scale, 48 * scale).webp({ lossless: true }).toFile(path.join(directory, 'ic_launcher.webp'));
    // Adaptive masks keep the artwork within the central 72dp safe area.
    await sharp(opaqueIcon).resize(72 * scale, 72 * scale).extend({
      top: 18 * scale, bottom: 18 * scale, left: 18 * scale, right: 18 * scale, background: '#000000',
    }).removeAlpha().webp({ lossless: true }).toFile(path.join(directory, 'ic_launcher_foreground.webp'));
  }
  // OS status icons require a monochrome silhouette of the same artwork.
  const notificationIcon = await sharp(glyphSource).resize(96, 96)
    .negate({ alpha: false }).png().toBuffer();
  await fs.writeFile(path.join(root, 'packages/mobile-app/assets/notification-icon.png'), notificationIcon);
  await fs.writeFile(
    path.join(root, 'packages/mobile-app/android/app/src/main/res/drawable-nodpi/notification_icon.png'),
    notificationIcon,
  );
  await generateTrayIcons(root);
  await syncSharedBranding(notificationIcon);
  console.log('Generated desktop, Host, mobile, web and browser-extension app icons.');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main, generateSurfaceIcons, generateBrowserIcons };
