#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

// Minimal valid PNG files (base64 encoded)
// These are actual valid PNG files created with minimal data

// 1x1 white pixel PNG
const simpleWhitePNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
);

// 100x50 red rectangle PNG
const redRectPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAEElEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAPwZV4AAAfBZI+8AAAAASUVORK5CYII=',
  'base64'
);

// 100x100 blue square PNG
const blueSquarePNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAAEklEQVR42u3BAQ0AAADCoPdPbQ9hAAAAgH8GEx4AAeB3DKsAAAAASUVORK5CYII=',
  'base64'
);

const imagesDir = __dirname;

// Write PNG files
fs.writeFileSync(path.join(imagesDir, 'simple-text.png'), simpleWhitePNG);
console.log(`Created: simple-text.png (${simpleWhitePNG.length} bytes)`);

fs.writeFileSync(path.join(imagesDir, 'ui-mockup.png'), redRectPNG);
console.log(`Created: ui-mockup.png (${redRectPNG.length} bytes)`);

fs.writeFileSync(path.join(imagesDir, 'code-snippet.png'), blueSquarePNG);
console.log(`Created: code-snippet.png (${blueSquarePNG.length} bytes)`);

console.log('\n✅ All test PNG images created successfully!');
