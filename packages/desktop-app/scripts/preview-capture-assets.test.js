const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { validatePreviewCaptureAssets } = require('./validate-dist-assets');
test('a deploy requires the real preview renderer and CSS, including cached builds', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-assets-'));
  try {
    assert.throws(() => validatePreviewCaptureAssets(root), /preview-capture.html/);
    fs.writeFileSync(
      path.join(root, 'preview-capture.html'),
      '<script src="./assets/preview.js"></script><link href="./assets/preview.css"/>'
    );
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'assets/preview.js'), 'renderer');
    assert.throws(() => validatePreviewCaptureAssets(root), /preview.css/);
    fs.writeFileSync(path.join(root, 'assets/preview.css'), 'body {}');
    assert.equal(validatePreviewCaptureAssets(root), true);
    fs.writeFileSync(path.join(root, 'assets/preview.js'), '');
    assert.throws(() => validatePreviewCaptureAssets(root), /preview.js/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
