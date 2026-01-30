#!/usr/bin/env node

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
let sharp = null;
try {
  // Optional fallback when ImageMagick is unavailable
  sharp = require('sharp');
} catch {
  sharp = null;
}

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const brandingDir = path.join(__dirname, '..', 'assets', 'branding');
const generatedDir = path.join(brandingDir, 'generated');
const cacheStamp = path.join(generatedDir, '.branding-assets.stamp');
const lockFile = path.join(generatedDir, '.branding-assets.lock');

const sourceIcon = path.join(brandingDir, 'icon-source.png');
const transparentSquare = path.join(generatedDir, 'icon-square-transparent.png');
const appSquare = path.join(generatedDir, 'icon-square-app.png');
const trimmedIcon = path.join(generatedDir, 'icon-trimmed.png');
const markIcon = path.join(generatedDir, 'icon-mark.png');
const markMask = path.join(generatedDir, 'icon-mask.png');

const iconSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const logoSize = 512;
const faviconSize = 64;
const traySize = 32;
const appBackground = '#1a1c2d';
const transparentFuzz = '3%';
const contentScale = 0.9;
const backgroundFuzz = '12%';
const markThreshold = '55%';
const lockTimeoutMs = 5 * 60 * 1000;
// Rounded corner radius as percentage of icon size (22.4% matches macOS superellipse)
const cornerRadiusPercent = 0.224;

function hasCommand(cmd, label) {
  try {
    execSync(cmd, { stdio: 'ignore' });
    return true;
  } catch (error) {
    console.warn(`⚠️  Missing dependency: ${label}`);
    return false;
  }
}

function run(cmd) {
  execSync(cmd, { stdio: 'inherit' });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(from, to) {
  ensureDir(path.dirname(to));
  fs.copyFileSync(from, to);
}

function getMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch (error) {
    return null;
  }
}

function hasFreshOutputs(minMtimeMs) {
  const requiredGenerated = [
    transparentSquare,
    appSquare,
    trimmedIcon,
    markIcon,
    path.join(generatedDir, `logo-${logoSize}x${logoSize}.png`),
  ];
  const requiredIcons = iconSizes.map(size => path.join(generatedDir, `icon-${size}x${size}.png`));
  const requiredOutputs = [
    ...requiredGenerated,
    ...requiredIcons,
    path.join(repoRoot, 'assets', 'icons', 'icon.png'),
    path.join(repoRoot, 'assets', 'icons', 'icon.ico'),
    path.join(repoRoot, 'assets', 'icons', 'icon.ico.png'),
    path.join(repoRoot, 'assets', 'icons', 'linux-icon.png'),
    path.join(repoRoot, 'packages', 'mobile-app', 'assets', 'icon.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public', 'logo.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public', 'favicon.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'favicon.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'favicon.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo-icon.png'),
    path.join(
      repoRoot,
      'packages',
      'desktop-app',
      'resources',
      'assets',
      'icons',
      'aglit-trayTemplate.png'
    ),
  ];

  return requiredOutputs.every(filePath => {
    const mtime = getMtimeMs(filePath);
    return mtime !== null && mtime >= minMtimeMs;
  });
}

function isUpToDate() {
  const sourceMtime = getMtimeMs(sourceIcon);
  const scriptMtime = getMtimeMs(__filename);
  const stampMtime = getMtimeMs(cacheStamp);
  if (!sourceMtime || !scriptMtime) {
    return false;
  }

  const minMtime = Math.max(sourceMtime, scriptMtime);
  return Boolean(stampMtime && stampMtime >= minMtime && hasFreshOutputs(minMtime));
}

function acquireLock() {
  if (fs.existsSync(lockFile)) {
    const lockMtime = getMtimeMs(lockFile);
    if (lockMtime && Date.now() - lockMtime < lockTimeoutMs) {
      console.warn('⚠️  Branding asset generation already running, skipping.');
      return false;
    }
    fs.rmSync(lockFile, { force: true });
  }

  fs.closeSync(fs.openSync(lockFile, 'wx'));
  return true;
}

function identifySize(filePath) {
  const output = execSync(`magick identify -format "%w %h" "${filePath}"`, {
    encoding: 'utf-8',
  }).trim();
  const [width, height] = output.split(/\s+/).map(Number);
  return { width, height };
}

function getPixelColor(filePath, x, y) {
  const output = execSync(`magick "${filePath}" -format "%[pixel:p{${x},${y}}]" info:`, {
    encoding: 'utf-8',
  }).trim();
  return output;
}

function getCornerColor(filePath) {
  const output = execSync(`magick "${filePath}" -format "%[pixel:p{0,0}]" info:`, {
    encoding: 'utf-8',
  }).trim();
  return output;
}

function createTransparentSquare() {
  if (!fs.existsSync(sourceIcon)) {
    console.error(`❌ Source icon not found: ${sourceIcon}`);
    process.exit(1);
  }

  const { width, height } = identifySize(sourceIcon);
  const size = Math.max(width, height);

  // Remove background to create transparent version for logo-icon usage
  const backgroundColor = getCornerColor(sourceIcon);
  run(
    `magick "${sourceIcon}" -fuzz ${backgroundFuzz} -transparent "${backgroundColor}" "${trimmedIcon}"`
  );

  // Create black silhouette for tray icon and startup screen
  run(
    `magick "${trimmedIcon}" -alpha extract \\( +clone -fill black -colorize 100% \\) +swap -alpha off -compose copy_opacity -composite "${markIcon}"`
  );

  // Create transparent square (logo only, no background)
  run(
    `magick "${trimmedIcon}" -background none -gravity center -extent ${size}x${size} "${transparentSquare}"`
  );
}

function createAppSquare() {
  // For the app icon, use the source directly (it already has the correct background)
  // Add padding by making the content smaller relative to the final square
  const { width, height } = identifySize(sourceIcon);
  const size = Math.max(width, height);
  const paddedSize = Math.round(size * 1.15); // 15% padding on each side
  const contentSize = Math.round(size * 0.85); // Scale down content to 85%

  run(
    `magick "${sourceIcon}" -resize ${contentSize}x${contentSize} -background "${appBackground}" -gravity center -extent ${paddedSize}x${paddedSize} "${appSquare}"`
  );
}

function generateSizedIcons(baseFile, prefix) {
  for (const size of iconSizes) {
    const outputFile = path.join(generatedDir, `${prefix}-${size}x${size}.png`);
    run(`magick "${baseFile}" -resize ${size}x${size} "${outputFile}"`);
  }
}

function applyRoundedCorners(iconFile, size) {
  const radius = Math.round(size * cornerRadiusPercent);
  const maskFile = path.join(generatedDir, `mask-${size}.png`);
  const tempFile = path.join(generatedDir, `temp-rounded-${size}.png`);

  // Create rounded rectangle mask
  run(
    `magick -size ${size}x${size} xc:none -draw "roundrectangle 0,0 ${size - 1},${size - 1} ${radius},${radius}" "${maskFile}"`
  );

  // Apply mask to icon for rounded corners with transparency
  run(`magick "${iconFile}" "${maskFile}" -compose dst-in -composite "${tempFile}"`);

  // Replace original with rounded version
  fs.renameSync(tempFile, iconFile);

  // Clean up mask
  fs.unlinkSync(maskFile);
}

function applyRoundedCornersToAllIcons() {
  for (const size of iconSizes) {
    const iconFile = path.join(generatedDir, `icon-${size}x${size}.png`);
    applyRoundedCorners(iconFile, size);
  }
}

function generateIcns() {
  const iconsetDir = path.join(generatedDir, 'icon.iconset');
  if (fs.existsSync(iconsetDir)) {
    fs.rmSync(iconsetDir, { recursive: true, force: true });
  }
  fs.mkdirSync(iconsetDir);

  const macIconMap = {
    16: ['icon_16x16.png'],
    32: ['icon_16x16@2x.png', 'icon_32x32.png'],
    128: ['icon_128x128.png'],
    256: ['icon_128x128@2x.png', 'icon_256x256.png'],
    512: ['icon_256x256@2x.png', 'icon_512x512.png'],
    1024: ['icon_512x512@2x.png'],
  };

  for (const [size, names] of Object.entries(macIconMap)) {
    const source = path.join(generatedDir, `icon-${size}x${size}.png`);
    for (const name of names) {
      fs.copyFileSync(source, path.join(iconsetDir, name));
    }
  }

  const icnsTarget = path.join(repoRoot, 'assets', 'icons', 'icon.icns');
  run(`iconutil -c icns "${iconsetDir}" -o "${icnsTarget}"`);
  fs.rmSync(iconsetDir, { recursive: true, force: true });
}

function generateIco() {
  // Generate Windows .ico file containing multiple sizes using ImageMagick
  const icoTarget = path.join(repoRoot, 'assets', 'icons', 'icon.ico');
  const icoSizes = [16, 32, 48, 64, 128, 256];
  const icoInputs = icoSizes
    .map(size => `"${path.join(generatedDir, `icon-${size}x${size}.png`)}"`)
    .join(' ');
  run(`magick ${icoInputs} "${icoTarget}"`);
}

function copyOutputs() {
  const assetsDir = path.join(repoRoot, 'assets', 'icons');
  const logoSource = path.join(generatedDir, `logo-${logoSize}x${logoSize}.png`);
  const faviconSource = path.join(generatedDir, `icon-${faviconSize}x${faviconSize}.png`);
  const androidResDir = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'android',
    'app',
    'src',
    'main',
    'res'
  );
  const trayTarget = path.join(
    repoRoot,
    'packages',
    'desktop-app',
    'resources',
    'assets',
    'icons',
    'aglit-trayTemplate.png'
  );

  ensureDir(assetsDir);

  for (const size of iconSizes) {
    copyFile(
      path.join(generatedDir, `icon-${size}x${size}.png`),
      path.join(assetsDir, `icon-${size}x${size}.png`)
    );
  }

  copyFile(path.join(generatedDir, 'icon-1024x1024.png'), path.join(assetsDir, 'icon.png'));
  copyFile(path.join(generatedDir, 'icon-256x256.png'), path.join(assetsDir, 'icon.ico.png'));
  copyFile(path.join(generatedDir, 'icon-512x512.png'), path.join(assetsDir, 'linux-icon.png'));

  copyFile(
    path.join(generatedDir, 'icon-1024x1024.png'),
    path.join(repoRoot, 'packages', 'mobile-app', 'assets', 'icon.png')
  );

  // Update Android launcher icons if the native project exists.
  if (fs.existsSync(androidResDir)) {
    const appSquareSource = path.join(generatedDir, 'icon-1024x1024.png');
    const foregroundSource = path.join(generatedDir, 'icon-trimmed.png');
    const mipmapSizes = {
      'mipmap-mdpi': 48,
      'mipmap-hdpi': 72,
      'mipmap-xhdpi': 96,
      'mipmap-xxhdpi': 144,
      'mipmap-xxxhdpi': 192,
    };

    Object.entries(mipmapSizes).forEach(([folder, size]) => {
      const dir = path.join(androidResDir, folder);
      ensureDir(dir);
      const launcherTarget = path.join(dir, 'ic_launcher.webp');
      const foregroundTarget = path.join(dir, 'ic_launcher_foreground.webp');
      const foregroundSize = Math.round(size * 2.25); // 108, 162, 216, 324, 432

      run(`magick "${appSquareSource}" -resize ${size}x${size} "${launcherTarget}"`);
      run(
        `magick "${foregroundSource}" -resize ${foregroundSize}x${foregroundSize} "${foregroundTarget}"`
      );
    });
  }

  copyFile(logoSource, path.join(repoRoot, 'packages', 'web-app', 'public', 'logo.png'));
  copyFile(faviconSource, path.join(repoRoot, 'packages', 'web-app', 'public', 'favicon.png'));
  copyFile(logoSource, path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo.png'));
  copyFile(
    faviconSource,
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'favicon.png')
  );

  copyFile(logoSource, path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo.png'));
  copyFile(faviconSource, path.join(repoRoot, 'packages', 'desktop-app', 'public', 'favicon.png'));

  // Public API chat-dist (built output checked into repo)
  const chatDistDir = path.join(repoRoot, 'packages', 'public-api', 'chat-dist');
  if (fs.existsSync(chatDistDir)) {
    copyFile(faviconSource, path.join(chatDistDir, 'favicon.png'));
  }

  // Create tray icon (inverted: black frame with transparent A cutout)
  const trayTemp = path.join(generatedDir, 'tray-temp.png');
  // Resize mark to fit in tray size with padding
  run(
    `magick "${markIcon}" -resize 22x22 -gravity center -background none -extent ${traySize}x${traySize} "${trayTemp}"`
  );
  // Extract alpha and invert it, then apply to black background
  run(`magick "${trayTemp}" -alpha extract -negate "${trayTemp}"`);
  run(
    `magick -size ${traySize}x${traySize} xc:black "${trayTemp}" -compose copy_opacity -composite "${trayTarget}"`
  );

  // Create logo-icon.png (black silhouette for startup screen on light backgrounds)
  const logoIconTarget = path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo-icon.png');
  run(
    `magick "${markIcon}" -resize 128x128 -gravity center -background none -extent 128x128 "${logoIconTarget}"`
  );

  // Also copy to web-app for LogoBadge component
  copyFile(logoIconTarget, path.join(repoRoot, 'packages', 'web-app', 'public', 'logo-icon.png'));
  copyFile(
    logoIconTarget,
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo-icon.png')
  );

  // Copy Windows .ico to desktop-app resources so extraResources includes it in packaged builds
  const icoSource = path.join(repoRoot, 'assets', 'icons', 'icon.ico');
  if (fs.existsSync(icoSource)) {
    copyFile(
      icoSource,
      path.join(repoRoot, 'packages', 'desktop-app', 'resources', 'assets', 'icons', 'icon.ico')
    );
  }
}

async function resizeWithSharp(input, output, size, format) {
  if (!sharp) {
    throw new Error('sharp not available for fallback icon resizing');
  }
  const pipeline = sharp(input).resize(size, size);
  if (format === 'webp') {
    await pipeline.webp({ quality: 90 }).toFile(output);
    return;
  }
  await pipeline.png().toFile(output);
}

async function runSharpFallback() {
  if (!sharp) {
    console.warn('⚠️  Skipping branding asset generation (sharp not installed).');
    return;
  }

  const sourceForApp = fs.existsSync(path.join(generatedDir, 'icon-1024x1024.png'))
    ? path.join(generatedDir, 'icon-1024x1024.png')
    : sourceIcon;
  const sourceForForeground = fs.existsSync(trimmedIcon) ? trimmedIcon : sourceIcon;

  const mobileIconTarget = path.join(repoRoot, 'packages', 'mobile-app', 'assets', 'icon.png');
  await resizeWithSharp(sourceForApp, mobileIconTarget, 1024, 'png');

  const androidResDir = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'android',
    'app',
    'src',
    'main',
    'res'
  );
  if (fs.existsSync(androidResDir)) {
    const mipmapSizes = {
      'mipmap-mdpi': 48,
      'mipmap-hdpi': 72,
      'mipmap-xhdpi': 96,
      'mipmap-xxhdpi': 144,
      'mipmap-xxxhdpi': 192,
    };
    for (const [folder, size] of Object.entries(mipmapSizes)) {
      const dir = path.join(androidResDir, folder);
      ensureDir(dir);
      const launcherTarget = path.join(dir, 'ic_launcher.webp');
      const foregroundTarget = path.join(dir, 'ic_launcher_foreground.webp');
      const foregroundSize = Math.round(size * 2.25);
      await resizeWithSharp(sourceForApp, launcherTarget, size, 'webp');
      await resizeWithSharp(sourceForForeground, foregroundTarget, foregroundSize, 'webp');
    }
    console.log('✅ Android launcher icons updated via sharp fallback.');
  }
}

function main() {
  const hasMagick = hasCommand('command -v magick', 'ImageMagick (magick)');
  if (!hasMagick) {
    console.warn('⚠️  ImageMagick missing; using sharp fallback for mobile/android icons.');
    runSharpFallback().catch(error => {
      console.warn('⚠️  Sharp fallback failed:', error);
    });
    return;
  }

  const hasIconutil = hasCommand('command -v iconutil', 'iconutil');

  ensureDir(generatedDir);

  if (!acquireLock()) {
    return;
  }

  try {
    if (isUpToDate()) {
      console.log('✅ Branding assets already up to date, skipping.');
      return;
    }

    console.log('🎨 Generating branding assets from icon-source.png...');
    createTransparentSquare();
    createAppSquare();
    generateSizedIcons(appSquare, 'icon');
    // Apply rounded corners to app icons (macOS-style superellipse)
    applyRoundedCornersToAllIcons();
    // Logo should have the dark background, same as app icons (also with rounded corners)
    const logoFile = path.join(generatedDir, `logo-${logoSize}x${logoSize}.png`);
    run(`magick "${appSquare}" -resize ${logoSize}x${logoSize} "${logoFile}"`);
    applyRoundedCorners(logoFile, logoSize);
    if (hasIconutil) {
      generateIcns();
    } else {
      console.warn('⚠️  Skipping icon.icns generation (iconutil not available).');
    }
    generateIco();
    copyOutputs();

    fs.writeFileSync(cacheStamp, JSON.stringify({ updatedAt: new Date().toISOString() }));
    console.log('✅ Branding assets updated.');
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
}

if (require.main === module) {
  main();
}
