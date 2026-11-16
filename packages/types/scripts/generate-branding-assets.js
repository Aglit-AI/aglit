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

const defaultAppSourceIcon = path.join(brandingDir, 'icon-source.png');
const defaultTransparentSourceIcon = path.join(brandingDir, 'icon-transparent.png');
const transparentSquare = path.join(generatedDir, 'icon-square-transparent.png');
const appSquare = path.join(generatedDir, 'icon-square-app.png');
const trimmedIcon = path.join(generatedDir, 'icon-trimmed.png');
const markIcon = path.join(generatedDir, 'icon-mark.png');
const markMask = path.join(generatedDir, 'icon-mask.png');

const iconSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const extensionIconSizes = [16, 32, 48, 128];
const logoSize = 512;
const faviconSize = 64;
const traySize = 32;
const trayGlyphSize = 26;
const appBackground = '#071326';
const transparentFuzz = '3%';
const contentScale = 1;
const appContentScale = 0.84;
const appGlyphOffsetXPercent = -0.035;
const appGlyphOffsetYPercent = 0.055;
const lockTimeoutMs = 5 * 60 * 1000;
// Rounded corner radius as percentage of icon size (22.4% matches macOS superellipse)
const cornerRadiusPercent = 0.224;
// The source icon may already include final styling (e.g. liquid glass).
// Keep post-processing off by default; opt in only when explicitly requested.
const liquidGlassEnabled = process.env.AGLIT_ICON_LIQUID_GLASS === '1';
const liquidGlassMinSize = 64;

function parseCliArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--app-icon') {
      args.appIcon = argv[index + 1];
      index += 1;
    } else if (token === '--transparent-icon') {
      args.transparentIcon = argv[index + 1];
      index += 1;
    }
  }
  return args;
}

const cliArgs = parseCliArgs(process.argv.slice(2));
const appSourceIcon = path.resolve(
  cliArgs.appIcon || process.env.AGLIT_BRAND_APP_ICON || defaultAppSourceIcon
);
const transparentSourceIcon = path.resolve(
  cliArgs.transparentIcon ||
    process.env.AGLIT_BRAND_TRANSPARENT_ICON ||
    defaultTransparentSourceIcon
);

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
  const mobileAndroidResDir = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'android',
    'app',
    'src',
    'main',
    'res'
  );
  const mobileIosAppIcon = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'ios',
    'AglitAI',
    'Images.xcassets',
    'AppIcon.appiconset',
    'App-Icon-1024x1024@1x.png'
  );
  const mobileTrimmedIcon = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'assets',
    'icon-trimmed.png'
  );
  const desktopDistDirs = [
    path.join(repoRoot, 'packages', 'desktop-app', 'dist-dev'),
    path.join(repoRoot, 'packages', 'desktop-app', 'dist'),
  ];
  const webDistDirs = [path.join(repoRoot, 'packages', 'web-app', 'dist-app')];
  const chromeExtensionIconsDir = path.join(repoRoot, 'packages', 'chrome-extension', 'icons');
  const safariExtensionIconsDir = path.join(repoRoot, 'packages', 'safari-extension', 'icons');
  const hasMobileAndroidRes = fs.existsSync(mobileAndroidResDir);
  const hasMobileIosAppIcon = fs.existsSync(mobileIosAppIcon);
  const hasRemoteAccessDist = fs.existsSync(
    path.join(repoRoot, 'packages', 'public-api', 'remote-access-dist')
  );
  const hasIcnsOutput = fs.existsSync(path.join(repoRoot, 'assets', 'icons', 'icon.icns'));
  const hasChromeExtensionIcons = fs.existsSync(chromeExtensionIconsDir);
  const hasSafariExtensionIcons = fs.existsSync(safariExtensionIconsDir);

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
    mobileTrimmedIcon,
    path.join(repoRoot, 'packages', 'web-app', 'public', 'logo.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public', 'favicon.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public', 'logo-icon.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'favicon.png'),
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo-icon.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'favicon.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo-icon.png'),
    path.join(repoRoot, 'packages', 'desktop-app', 'resources', 'assets', 'icons', 'icon.ico'),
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

  if (hasIcnsOutput) {
    requiredOutputs.push(path.join(repoRoot, 'assets', 'icons', 'icon.icns'));
  }

  if (hasMobileAndroidRes) {
    requiredOutputs.push(
      path.join(mobileAndroidResDir, 'mipmap-mdpi', 'ic_launcher.webp'),
      path.join(mobileAndroidResDir, 'mipmap-hdpi', 'ic_launcher.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xhdpi', 'ic_launcher.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xxhdpi', 'ic_launcher.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xxxhdpi', 'ic_launcher.webp'),
      path.join(mobileAndroidResDir, 'mipmap-mdpi', 'ic_launcher_foreground.webp'),
      path.join(mobileAndroidResDir, 'mipmap-hdpi', 'ic_launcher_foreground.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xhdpi', 'ic_launcher_foreground.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xxhdpi', 'ic_launcher_foreground.webp'),
      path.join(mobileAndroidResDir, 'mipmap-xxxhdpi', 'ic_launcher_foreground.webp'),
      path.join(mobileAndroidResDir, 'drawable-mdpi', 'splashscreen_logo.png'),
      path.join(mobileAndroidResDir, 'drawable-hdpi', 'splashscreen_logo.png'),
      path.join(mobileAndroidResDir, 'drawable-xhdpi', 'splashscreen_logo.png'),
      path.join(mobileAndroidResDir, 'drawable-xxhdpi', 'splashscreen_logo.png'),
      path.join(mobileAndroidResDir, 'drawable-xxxhdpi', 'splashscreen_logo.png')
    );
  }

  if (hasMobileIosAppIcon) {
    requiredOutputs.push(mobileIosAppIcon);
  }

  if (hasRemoteAccessDist) {
    const remoteAccessDistDir = path.join(repoRoot, 'packages', 'public-api', 'remote-access-dist');
    requiredOutputs.push(
      path.join(remoteAccessDistDir, 'favicon.png'),
      path.join(remoteAccessDistDir, 'logo.png'),
      path.join(remoteAccessDistDir, 'logo-icon.png')
    );
  }

  if (hasChromeExtensionIcons) {
    extensionIconSizes.forEach(size => {
      requiredOutputs.push(path.join(chromeExtensionIconsDir, `icon-${size}x${size}.png`));
    });
  }

  if (hasSafariExtensionIcons) {
    extensionIconSizes.forEach(size => {
      requiredOutputs.push(path.join(safariExtensionIconsDir, `icon-${size}x${size}.png`));
    });
  }

  [...desktopDistDirs, ...webDistDirs]
    .filter(distDir => fs.existsSync(distDir))
    .forEach(distDir => {
      requiredOutputs.push(
        path.join(distDir, 'logo.png'),
        path.join(distDir, 'favicon.png'),
        path.join(distDir, 'logo-icon.png')
      );
    });

  return requiredOutputs.every(filePath => {
    const mtime = getMtimeMs(filePath);
    return mtime !== null && mtime >= minMtimeMs;
  });
}

function isUpToDate() {
  const sourceMtime = getMtimeMs(appSourceIcon);
  const transparentSourceMtime = fs.existsSync(transparentSourceIcon)
    ? getMtimeMs(transparentSourceIcon)
    : sourceMtime;
  const scriptMtime = getMtimeMs(__filename);
  const stampMtime = getMtimeMs(cacheStamp);
  if (!sourceMtime || !scriptMtime) {
    return false;
  }

  const minMtime = Math.max(sourceMtime, transparentSourceMtime || 0, scriptMtime);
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

function identifyChannels(filePath) {
  return execSync(`magick identify -format "%[channels]" "${filePath}"`, {
    encoding: 'utf-8',
  })
    .trim()
    .toLowerCase();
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
  const sourceForTransparent = fs.existsSync(transparentSourceIcon)
    ? transparentSourceIcon
    : appSourceIcon;
  const tempTransparent = path.join(generatedDir, 'temp-transparent-source.png');
  const tempTrimmed = path.join(generatedDir, 'temp-transparent-trimmed.png');

  if (!fs.existsSync(sourceForTransparent)) {
    console.error(`❌ Transparent source icon not found: ${sourceForTransparent}`);
    process.exit(1);
  }

  // Prefer explicit transparent-source pixels as-is. Fallback to color-key removal if no alpha channel.
  if (identifyChannels(sourceForTransparent).includes('a')) {
    run(`magick "${sourceForTransparent}" -background none "${tempTransparent}"`);
  } else {
    const backgroundColor = getCornerColor(sourceForTransparent);
    run(
      `magick "${sourceForTransparent}" -fuzz ${transparentFuzz} -transparent "${backgroundColor}" "${tempTransparent}"`
    );
  }

  // Remove excess transparent margin so tray/logo/foreground assets use a zoomed-in glyph.
  run(`magick "${tempTransparent}" -alpha set -trim +repage "${tempTrimmed}"`);
  const { width, height } = identifySize(tempTrimmed);
  const size = Math.max(width, height);
  run(
    `magick "${tempTrimmed}" -background none -gravity center -extent ${size}x${size} "${trimmedIcon}"`
  );

  // Create black silhouette for tray icon and startup screen
  run(
    `magick "${trimmedIcon}" -alpha extract \\( +clone -fill black -colorize 100% \\) +swap -alpha off -compose copy_opacity -composite "${markIcon}"`
  );

  // Create transparent square (logo only, no background)
  run(
    `magick "${trimmedIcon}" -background none -gravity center -extent ${size}x${size} "${transparentSquare}"`
  );

  fs.rmSync(tempTransparent, { force: true });
  fs.rmSync(tempTrimmed, { force: true });
}

function createAppSquare() {
  const sourceForApp = fs.existsSync(trimmedIcon)
    ? trimmedIcon
    : fs.existsSync(transparentSourceIcon)
      ? transparentSourceIcon
      : appSourceIcon;

  if (!fs.existsSync(sourceForApp)) {
    console.error(`❌ App source icon not found: ${sourceForApp}`);
    process.exit(1);
  }

  // Build the app icon from the transparent glyph when available so the background
  // is created here instead of being baked into the source artwork.
  const trimmedAppSource = path.join(generatedDir, 'temp-app-source-trimmed.png');
  const resizedAppSource = path.join(generatedDir, 'temp-app-source-resized.png');
  run(`magick "${sourceForApp}" -alpha set -trim +repage "${trimmedAppSource}"`);

  // For app icons, preserve source composition and avoid extra shrink/padding after trim.
  const { width, height } = identifySize(trimmedAppSource);
  const size = Math.max(width, height);
  const paddedSize = size;
  const contentSize = Math.round(size * appContentScale);
  const offsetX = Math.round(paddedSize * appGlyphOffsetXPercent);
  const offsetY = Math.round(paddedSize * appGlyphOffsetYPercent);

  run(`magick "${trimmedAppSource}" -resize ${contentSize}x${contentSize} "${resizedAppSource}"`);
  run(
    `magick -size ${paddedSize}x${paddedSize} xc:"${appBackground}" "${resizedAppSource}" -gravity center -geometry ${offsetX >= 0 ? '+' : ''}${offsetX}${offsetY >= 0 ? '+' : ''}${offsetY} -compose over -composite -alpha remove -alpha off "${appSquare}"`
  );
  fs.rmSync(trimmedAppSource, { force: true });
  fs.rmSync(resizedAppSource, { force: true });
}

function generateSizedIcons(baseFile, prefix) {
  for (const size of iconSizes) {
    const outputFile = path.join(generatedDir, `${prefix}-${size}x${size}.png`);
    run(
      `magick "${baseFile}" -resize ${size}x${size} -type TrueColorMatte -define png:color-type=6 "${outputFile}"`
    );
  }
}

function applyRoundedCorners(iconFile, size) {
  const radius = Math.round(size * cornerRadiusPercent);
  const maskFile = path.join(generatedDir, `mask-${size}.png`);
  const tempFile = path.join(generatedDir, `temp-rounded-${size}.png`);

  // Create an explicit alpha mask: white rounded rect on black background.
  run(
    `magick -size ${size}x${size} xc:black -fill white -stroke none -draw "roundrectangle 0,0 ${size - 1},${size - 1} ${radius},${radius}" "${maskFile}"`
  );

  // Copy mask luminance to alpha, preserving icon color channels.
  run(
    `magick "${iconFile}" "${maskFile}" -alpha off -compose copy_opacity -composite "${tempFile}"`
  );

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

function applyLiquidGlassEffect(iconFile, size) {
  if (!liquidGlassEnabled || size < liquidGlassMinSize) {
    return;
  }

  const alphaFile = path.join(generatedDir, `alpha-${size}.png`);
  const glossGradient = path.join(generatedDir, `gloss-gradient-${size}.png`);
  const glossSpot = path.join(generatedDir, `gloss-spot-${size}.png`);
  const glossCombined = path.join(generatedDir, `gloss-combined-${size}.png`);
  const glossMasked = path.join(generatedDir, `gloss-masked-${size}.png`);
  const rimFile = path.join(generatedDir, `rim-${size}.png`);
  const rimMasked = path.join(generatedDir, `rim-masked-${size}.png`);
  const tempFile = path.join(generatedDir, `temp-glass-${size}.png`);
  const finalFile = path.join(generatedDir, `temp-glass-final-${size}.png`);

  const radius = Math.round(size * cornerRadiusPercent);
  const inset = Math.max(1, Math.round(size * 0.02));
  const rimRadius = Math.max(1, radius - inset);
  const rimStroke = Math.max(1, Math.round(size * 0.012));
  const topHighlightHeight = Math.max(2, Math.round(size * 0.68));
  const spotW = Math.max(2, Math.round(size * 0.88));
  const spotH = Math.max(2, Math.round(size * 0.46));
  const spotBlur = Math.max(2, Math.round(size * 0.012));
  const spotYOffset = Math.round(size * 0.03);

  run(`magick "${iconFile}" -alpha extract "${alphaFile}"`);
  run(
    `magick -size ${size}x${size} xc:none \\( -size ${size}x${topHighlightHeight} gradient:#FFFFFF66-#FFFFFF00 \\) -gravity north -composite "${glossGradient}"`
  );
  run(
    `magick -size ${spotW}x${spotH} radial-gradient:#FFFFFF59-#FFFFFF00 -blur 0x${spotBlur} "${glossSpot}"`
  );
  run(
    `magick "${glossGradient}" "${glossSpot}" -gravity north -geometry +0+${spotYOffset} -compose screen -composite "${glossCombined}"`
  );
  run(`magick "${glossCombined}" "${alphaFile}" -compose copy_opacity -composite "${glossMasked}"`);
  run(
    `magick -size ${size}x${size} xc:none -fill none -stroke "rgba(255,255,255,0.24)" -strokewidth ${rimStroke} -draw "roundrectangle ${inset},${inset} ${size - 1 - inset},${size - 1 - inset} ${rimRadius},${rimRadius}" "${rimFile}"`
  );
  run(`magick "${rimFile}" "${alphaFile}" -compose copy_opacity -composite "${rimMasked}"`);
  run(`magick "${iconFile}" "${glossMasked}" -compose screen -composite "${tempFile}"`);
  run(`magick "${tempFile}" "${rimMasked}" -compose over -composite "${finalFile}"`);

  fs.renameSync(finalFile, iconFile);
  [
    alphaFile,
    glossGradient,
    glossSpot,
    glossCombined,
    glossMasked,
    rimFile,
    rimMasked,
    tempFile,
  ].forEach(file => fs.rmSync(file, { force: true }));
}

function applyLiquidGlassToAllIcons() {
  for (const size of iconSizes) {
    const iconFile = path.join(generatedDir, `icon-${size}x${size}.png`);
    applyLiquidGlassEffect(iconFile, size);
  }
}

function generateIcns() {
  const icnsTarget = path.join(repoRoot, 'assets', 'icons', 'icon.icns');
  const tempIcnsDir = path.join(generatedDir, 'icns-pngs');
  ensureDir(tempIcnsDir);

  const icnsTypeMap = [
    { size: 16, type: 'icp4' },
    { size: 32, type: 'icp5' },
    { size: 64, type: 'icp6' },
    { size: 128, type: 'ic07' },
    { size: 256, type: 'ic08' },
    { size: 512, type: 'ic09' },
    { size: 1024, type: 'ic10' },
  ];

  const chunks = [];
  for (const { size, type } of icnsTypeMap) {
    const source = path.join(generatedDir, `icon-${size}x${size}.png`);
    const normalized = path.join(tempIcnsDir, `${size}.png`);
    run(
      `magick "${source}" -depth 8 -type TrueColorAlpha -define png:color-type=6 PNG32:"${normalized}"`
    );
    const png = fs.readFileSync(normalized);
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(png.length + 8, 4);
    chunks.push(header, png);
  }

  const totalLength = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLength, 4);
  fs.mkdirSync(path.dirname(icnsTarget), { recursive: true });
  fs.writeFileSync(icnsTarget, Buffer.concat([fileHeader, ...chunks], totalLength));
  fs.rmSync(tempIcnsDir, { recursive: true, force: true });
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
  const faviconSource = path.join(repoRoot, 'packages', 'web-app', 'public', 'favicon.png');
  const faviconGlyphSize = Math.round(faviconSize * 0.9375);
  run(
    `magick "${transparentSquare}" -resize ${faviconGlyphSize}x${faviconGlyphSize} -background none -gravity center -extent ${faviconSize}x${faviconSize} "${faviconSource}"`
  );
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
  const mobileIosAppIcon = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'ios',
    'AglitAI',
    'Images.xcassets',
    'AppIcon.appiconset',
    'App-Icon-1024x1024@1x.png'
  );
  const mobileTrimmedIcon = path.join(
    repoRoot,
    'packages',
    'mobile-app',
    'assets',
    'icon-trimmed.png'
  );
  const runtimeDistDirs = [
    path.join(repoRoot, 'packages', 'desktop-app', 'dist-dev'),
    path.join(repoRoot, 'packages', 'desktop-app', 'dist'),
    path.join(repoRoot, 'packages', 'web-app', 'dist-app'),
  ];
  const chromeExtensionIconsDir = path.join(repoRoot, 'packages', 'chrome-extension', 'icons');
  const safariExtensionIconsDir = path.join(repoRoot, 'packages', 'safari-extension', 'icons');

  ensureDir(assetsDir);

  for (const size of iconSizes) {
    copyFile(
      path.join(generatedDir, `icon-${size}x${size}.png`),
      path.join(assetsDir, `icon-${size}x${size}.png`)
    );
  }

  if (fs.existsSync(chromeExtensionIconsDir)) {
    extensionIconSizes.forEach(size => {
      copyFile(
        path.join(generatedDir, `icon-${size}x${size}.png`),
        path.join(chromeExtensionIconsDir, `icon-${size}x${size}.png`)
      );
    });
  }

  if (fs.existsSync(safariExtensionIconsDir)) {
    extensionIconSizes.forEach(size => {
      copyFile(
        path.join(generatedDir, `icon-${size}x${size}.png`),
        path.join(safariExtensionIconsDir, `icon-${size}x${size}.png`)
      );
    });
  }

  copyFile(path.join(generatedDir, 'icon-1024x1024.png'), path.join(assetsDir, 'icon.png'));
  copyFile(path.join(generatedDir, 'icon-256x256.png'), path.join(assetsDir, 'icon.ico.png'));
  copyFile(path.join(generatedDir, 'icon-512x512.png'), path.join(assetsDir, 'linux-icon.png'));

  copyFile(
    path.join(generatedDir, 'icon-1024x1024.png'),
    path.join(repoRoot, 'packages', 'mobile-app', 'assets', 'icon.png')
  );
  copyFile(trimmedIcon, mobileTrimmedIcon);
  if (fs.existsSync(path.dirname(mobileIosAppIcon))) {
    copyFile(path.join(generatedDir, 'icon-1024x1024.png'), mobileIosAppIcon);
  }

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

    // Keep Android splash logos aligned with the current mark icon.
    const splashSizes = {
      'drawable-mdpi': 288,
      'drawable-hdpi': 432,
      'drawable-xhdpi': 576,
      'drawable-xxhdpi': 864,
      'drawable-xxxhdpi': 1152,
    };
    Object.entries(splashSizes).forEach(([folder, size]) => {
      const dir = path.join(androidResDir, folder);
      ensureDir(dir);
      const splashLogoTarget = path.join(dir, 'splashscreen_logo.png');
      run(
        `magick "${foregroundSource}" -resize ${size}x${size} -background none -gravity center -extent ${size}x${size} "${splashLogoTarget}"`
      );
    });
  }

  copyFile(logoSource, path.join(repoRoot, 'packages', 'web-app', 'public', 'logo.png'));
  copyFile(logoSource, path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo.png'));
  copyFile(
    faviconSource,
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'favicon.png')
  );

  copyFile(logoSource, path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo.png'));
  copyFile(faviconSource, path.join(repoRoot, 'packages', 'desktop-app', 'public', 'favicon.png'));
  runtimeDistDirs
    .filter(distDir => fs.existsSync(distDir))
    .forEach(distDir => {
      copyFile(logoSource, path.join(distDir, 'logo.png'));
      copyFile(faviconSource, path.join(distDir, 'favicon.png'));
    });

  // Public API remote-access-dist (built output checked into repo)
  const remoteAccessDistDir = path.join(repoRoot, 'packages', 'public-api', 'remote-access-dist');
  if (fs.existsSync(remoteAccessDistDir)) {
    copyFile(faviconSource, path.join(remoteAccessDistDir, 'favicon.png'));
    copyFile(logoSource, path.join(remoteAccessDistDir, 'logo.png'));
  }

  ensureDir(path.dirname(trayTarget));
  // Create tray icon as a template glyph (transparent background with A silhouette).
  run(
    `magick "${markIcon}" -resize ${trayGlyphSize}x${trayGlyphSize} -gravity center -background none -extent ${traySize}x${traySize} "${trayTarget}"`
  );

  // Create logo-icon.png (black silhouette for startup screen on light backgrounds)
  const logoIconTarget = path.join(repoRoot, 'packages', 'desktop-app', 'public', 'logo-icon.png');
  ensureDir(path.dirname(logoIconTarget));
  run(
    `magick "${markIcon}" -resize 128x128 -gravity center -background none -extent 128x128 "${logoIconTarget}"`
  );

  // Also copy to web-app for LogoBadge component
  copyFile(logoIconTarget, path.join(repoRoot, 'packages', 'web-app', 'public', 'logo-icon.png'));
  copyFile(
    logoIconTarget,
    path.join(repoRoot, 'packages', 'web-app', 'public-store', 'logo-icon.png')
  );
  if (fs.existsSync(remoteAccessDistDir)) {
    copyFile(logoIconTarget, path.join(remoteAccessDistDir, 'logo-icon.png'));
  }
  runtimeDistDirs
    .filter(distDir => fs.existsSync(distDir))
    .forEach(distDir => {
      copyFile(logoIconTarget, path.join(distDir, 'logo-icon.png'));
    });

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
    : appSourceIcon;
  const sourceForForeground = fs.existsSync(trimmedIcon)
    ? trimmedIcon
    : fs.existsSync(transparentSourceIcon)
      ? transparentSourceIcon
      : appSourceIcon;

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
  const packageDirectory = process.env.AGLIT_PACKAGE_CD_PACKAGE_DIRECTORY;
  if (packageDirectory && packageDirectory !== 'packages/mobile-app') {
    console.log('Non-mobile package build preserves committed branding assets.');
    return;
  }
  // Public Desktop packages use the committed branding inputs. Regeneration
  // rewrites the frozen checkout differently across image-processing hosts.
  if (['darwin', 'win32'].includes(process.platform) && process.env.AGLIT_GITHUB_RELEASE === '1' &&
      process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
    console.log('Public Desktop build preserves committed branding assets.');
    return;
  }
  if (appSourceIcon === defaultAppSourceIcon && transparentSourceIcon === defaultTransparentSourceIcon) {
    if (process.platform === 'darwin') {
      require('../../../assets/generate-icons.js').main().catch(error => {
        console.error(error);
        process.exitCode = 1;
      });
    } else {
      console.log('Using the committed Aglit branding assets.');
    }
    return;
  }
  const hasMagick = hasCommand('command -v magick', 'ImageMagick (magick)');
  if (!hasMagick) {
    console.warn('⚠️  ImageMagick missing; using sharp fallback for mobile/android icons.');
    runSharpFallback().catch(error => {
      console.warn('⚠️  Sharp fallback failed:', error);
    });
    return;
  }

  ensureDir(generatedDir);

  if (!acquireLock()) {
    return;
  }

  try {
    if (isUpToDate()) {
      console.log('✅ Branding assets already up to date, skipping.');
      return;
    }

    console.log(
      `🎨 Generating branding assets:\n  app icon: ${appSourceIcon}\n  transparent icon: ${
        fs.existsSync(transparentSourceIcon) ? transparentSourceIcon : `(fallback) ${appSourceIcon}`
      }`
    );
    createTransparentSquare();
    createAppSquare();
    generateSizedIcons(appSquare, 'icon');
    // Apply rounded corners to app icons (macOS-style superellipse)
    applyRoundedCornersToAllIcons();
    applyLiquidGlassToAllIcons();
    // Logo should have the dark background, same as app icons (also with rounded corners)
    const logoFile = path.join(generatedDir, `logo-${logoSize}x${logoSize}.png`);
    run(`magick "${appSquare}" -resize ${logoSize}x${logoSize} "${logoFile}"`);
    applyRoundedCorners(logoFile, logoSize);
    applyLiquidGlassEffect(logoFile, logoSize);
    generateIcns();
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
