#!/usr/bin/env node

/**
 * Generate app icons from logo.png for all platforms
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const sourceIcon = path.join(__dirname, 'icons/icon.png');
const iconsDir = path.join(__dirname, 'icons');

console.log('🎨 Generating app icons from logo...');

// Check if source exists
if (!fs.existsSync(sourceIcon)) {
  console.error('❌ Source icon not found:', sourceIcon);
  process.exit(1);
}

// Icon sizes needed for different platforms
const sizes = {
  // macOS app icon sizes (for .icns)
  mac: [16, 32, 128, 256, 512, 1024],
  // Windows icon sizes (for .ico)
  win: [16, 32, 48, 64, 128, 256],
  // Linux icon sizes
  linux: [16, 32, 48, 64, 128, 256, 512]
};

function generatePngSizes() {
  console.log('📱 Generating PNG icons...');

  // Generate all sizes
  const allSizes = new Set([...sizes.mac, ...sizes.win, ...sizes.linux]);

  for (const size of allSizes) {
    const outputFile = path.join(iconsDir, `icon-${size}x${size}.png`);
    try {
      // For macOS icons, add white background with rounded corners
      if (sizes.mac.includes(size)) {
        // Create white background with rounded corners and center the icon
        const padding = Math.round(size * 0.05); // 5% padding (minimal space around icon)
        const iconSize = size - (padding * 2);
        const borderRadius = Math.round(size * 0.2237); // Apple's standard 22.37% border radius

        // First create a rounded white background using Python/PIL as fallback
        const roundedBgScript = `
import sys
from PIL import Image, ImageDraw
import os

size = ${size}
radius = ${borderRadius}
padding = ${padding}
icon_size = ${iconSize}

# Create white rounded rectangle background
bg = Image.new('RGBA', (size, size), (255, 255, 255, 255))
mask = Image.new('L', (size, size), 0)
draw = ImageDraw.Draw(mask)
draw.rounded_rectangle([0, 0, size-1, size-1], radius=radius, fill=255)
bg.putalpha(mask)

# Load and resize the star icon
try:
    icon = Image.open('${sourceIcon}').convert('RGBA')
    icon = icon.resize((icon_size, icon_size), Image.LANCZOS)

    # Calculate position to center the icon
    x = (size - icon_size) // 2
    y = (size - icon_size) // 2

    # Composite the icon onto the background
    bg.paste(icon, (x, y), icon)
    bg.save('${outputFile}')
    print("Success")
except Exception as e:
    print(f"Error: {e}")
    sys.exit(1)
`;

        try {
          // Try Python/PIL first for best quality rounded corners
          const fs = require('fs');
          const tempPythonScript = path.join(iconsDir, 'temp_rounded.py');
          fs.writeFileSync(tempPythonScript, roundedBgScript);
          execSync(`python3 "${tempPythonScript}"`, { stdio: 'pipe' });
          fs.unlinkSync(tempPythonScript);
          console.log(`✅ Generated ${size}x${size} macOS icon with rounded corners`);
        } catch (pythonError) {
          try {
            // Fallback to ImageMagick - create transparent rounded rectangle with white fill and black icon
            execSync(`magick -size ${size}x${size} xc:none -fill white -draw "roundrectangle 0,0 ${size-1},${size-1} ${borderRadius},${borderRadius}" \\( "${sourceIcon}" -resize ${iconSize}x${iconSize} \\) -gravity center -composite PNG:"${outputFile}"`, { stdio: 'pipe' });
            console.log(`✅ Generated ${size}x${size} macOS icon with rounded corners (ImageMagick)`);
          } catch (convertError) {
            // Final fallback to sips with padding
            execSync(`sips -z ${iconSize} ${iconSize} "${sourceIcon}" --out "${outputFile}"`, { stdio: 'inherit' });
            execSync(`sips -p ${size} ${size} --padToHeightWidth ${size} ${size} --padColor FFFFFF "${outputFile}"`, { stdio: 'inherit' });
            console.log(`✅ Generated ${size}x${size} icon with white background (square corners)`);
          }
        }
      } else {
        // For non-macOS, just resize normally
        execSync(`sips -z ${size} ${size} "${sourceIcon}" --out "${outputFile}"`, { stdio: 'inherit' });
        console.log(`✅ Generated ${size}x${size} icon`);
      }
    } catch (error) {
      console.error(`❌ Failed to generate ${size}x${size} icon:`, error.message);
    }
  }
}

function generateIcns() {
  console.log('🍎 Generating macOS .icns file...');

  const iconsetDir = path.join(iconsDir, 'icon.iconset');

  // Create iconset directory
  if (fs.existsSync(iconsetDir)) {
    execSync(`rm -rf "${iconsetDir}"`);
  }
  fs.mkdirSync(iconsetDir);

  // Copy icons with proper naming for iconset
  const macIconMap = {
    16: 'icon_16x16.png',
    32: ['icon_16x16@2x.png', 'icon_32x32.png'],
    128: 'icon_128x128.png',
    256: ['icon_128x128@2x.png', 'icon_256x256.png'],
    512: ['icon_256x256@2x.png', 'icon_512x512.png'],
    1024: 'icon_512x512@2x.png'
  };

  for (const [size, names] of Object.entries(macIconMap)) {
    const sourceFile = path.join(iconsDir, `icon-${size}x${size}.png`);
    const nameArray = Array.isArray(names) ? names : [names];

    for (const name of nameArray) {
      const targetFile = path.join(iconsetDir, name);
      try {
        execSync(`cp "${sourceFile}" "${targetFile}"`);
      } catch (error) {
        console.error(`❌ Failed to copy ${name}:`, error.message);
      }
    }
  }

  // Generate .icns file
  try {
    execSync(`iconutil -c icns "${iconsetDir}" -o "${path.join(iconsDir, 'icon.icns')}"`);
    console.log('✅ Generated icon.icns');

    // Clean up iconset directory
    execSync(`rm -rf "${iconsetDir}"`);
  } catch (error) {
    console.error('❌ Failed to generate .icns file:', error.message);
  }
}

function generateWindowsIcon() {
  console.log('🪟 Generating Windows .ico file...');

  // For Windows .ico, we'll create a special PNG for now
  // Note: Converting to actual .ico requires additional tools
  const win256 = path.join(iconsDir, 'icon-256x256.png');
  const winIcon = path.join(iconsDir, 'icon.ico.png');

  try {
    execSync(`cp "${win256}" "${winIcon}"`);
    console.log('✅ Generated icon.ico.png (use as Windows icon)');
  } catch (error) {
    console.error('❌ Failed to generate Windows icon:', error.message);
  }
}

function generateLinuxIcon() {
  console.log('🐧 Generating Linux icon...');

  const linux512 = path.join(iconsDir, 'icon-512x512.png');
  const linuxIcon = path.join(iconsDir, 'linux-icon.png');

  try {
    execSync(`cp "${linux512}" "${linuxIcon}"`);
    console.log('✅ Generated linux-icon.png');
  } catch (error) {
    console.error('❌ Failed to generate Linux icon:', error.message);
  }
}

function main() {
  try {
    generatePngSizes();
    generateIcns();
    generateWindowsIcon();
    generateLinuxIcon();

    console.log('🎉 Icon generation complete!');
    console.log('📁 Generated files:');

    const files = fs.readdirSync(iconsDir).filter(f => f.startsWith('icon'));
    files.forEach(file => {
      console.log(`   📎 ${file}`);
    });

  } catch (error) {
    console.error('❌ Icon generation failed:', error.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };