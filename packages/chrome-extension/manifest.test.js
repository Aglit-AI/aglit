const fs = require('fs');
const path = require('path');

describe('Chrome extension manifest', () => {
  const extensionRoot = __dirname;
  const manifestPath = path.join(extensionRoot, 'manifest.json');
  const requiredFiles = ['background.js', 'popup.html', 'popup.js', 'content-script.js'];

  it('has required files', () => {
    const missing = requiredFiles.filter(file => !fs.existsSync(path.join(extensionRoot, file)));
    expect(missing).toEqual([]);
  });

  it('uses manifest v3 with required fields', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(typeof manifest.name).toBe('string');
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(typeof manifest.version).toBe('string');
    expect(manifest.version.length).toBeGreaterThan(0);
  });
});
