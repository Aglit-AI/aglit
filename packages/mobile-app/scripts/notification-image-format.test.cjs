const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

test('notification images convert WebP, preserve PNG, and reject invalid data', {
  skip: process.platform !== 'darwin',
}, () => {
  const source = fs.readFileSync(path.join(__dirname, '../ios/NotificationService/NotificationService.swift'), 'utf8');
  // Compile the actual extension helper with the same Apple image framework.
  const helper = source.split('// MARK: - Notification Image Format')[1]?.split('class NotificationService:')[0];
  assert.ok(helper);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-notification-image-'));
  try {
    const script = path.join(directory, 'test.swift');
    fs.writeFileSync(script, `import Foundation
import ImageIO
${helper}
let webp = Data(base64Encoded: "UklGRkgAAABXRUJQVlA4IDwAAABQAwCdASogABgAPm00lkekIyIhKAgAgA2JZQB2APwAAJPWEAD+7ylH//0JPwSfgk/dP///MEr8g3XIAAA=")!
let converted = notificationAttachmentImage(webp)!
precondition(converted.fileExtension == "png")
let source = CGImageSourceCreateWithData(converted.data as CFData, nil)!
precondition(CGImageSourceGetType(source)! as String == "public.png")
precondition(CGImageSourceGetCount(source) == 1)
let preserved = notificationAttachmentImage(converted.data)!
precondition(preserved.data == converted.data && preserved.fileExtension == "png")
precondition(notificationAttachmentImage(Data("invalid image".utf8)) == nil)
`);
    const result = spawnSync('/usr/bin/swift', [script], { encoding: 'utf8', timeout: 45000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
