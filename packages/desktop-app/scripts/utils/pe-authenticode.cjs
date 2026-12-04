'use strict';
// Structural Windows PE/Authenticode helpers. No signature trust decisions:
// trust is Get-AuthenticodeSignature's job (windows-artifact-signing.cjs).
const fs = require('node:fs');
const crypto = require('node:crypto');

const fail = message => { throw Error(message || 'Invalid Windows PE image'); };

// Offsets of the fields Authenticode signing rewrites: the optional header
// CheckSum and the IMAGE_DIRECTORY_ENTRY_SECURITY data directory entry.
function layout(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null;
  const header = bytes.readUInt32LE(0x3c);
  if (header + 24 + 2 > bytes.length || bytes.readUInt32LE(header) !== 0x00004550) return null;
  const optional = header + 24, magic = bytes.readUInt16LE(optional);
  if (magic !== 0x10b && magic !== 0x20b) return null;
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const count = bytes.readUInt32LE(optional + (magic === 0x20b ? 108 : 92));
  if (count < 5 || directories + 5 * 8 > bytes.length) fail('Windows PE image has no security directory slot');
  const security = directories + 4 * 8;
  return {checksum: optional + 64, security, offset: bytes.readUInt32LE(security), size: bytes.readUInt32LE(security + 4)};
}

/** True when the first bytes are an MZ/PE image (exe, dll, node, pyd, sys...). */
function isPeFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(0x40);
    if (fs.readSync(fd, head, 0, 0x40, 0) < 0x40 || head[0] !== 0x4d || head[1] !== 0x5a) return false;
    const header = head.readUInt32LE(0x3c), signature = Buffer.alloc(4);
    return fs.readSync(fd, signature, 0, 4, header) === 4 && signature.readUInt32LE(0) === 0x00004550;
  } finally { fs.closeSync(fd); }
}

// Some stripped distributions leave a security-directory entry at EOF even
// though the certificate table itself has been removed. Clear only that entry.
function clearMissingCertificateTable(bytes) {
  const pe = layout(bytes);
  if (!pe || !pe.size || pe.offset !== bytes.length || pe.offset % 8 !== 0) return false;
  bytes.fill(0, pe.security, pe.security + 8);
  return true;
}

/** Size of the embedded Authenticode certificate table (0 = unsigned). */
function signatureSize(bytes) {
  const pe = layout(bytes);
  if (!pe) fail();
  if (!pe.size) return 0;
  if (pe.offset < pe.security || pe.offset + pe.size !== bytes.length) fail('Windows PE certificate table is not the image trailer');
  return pe.size;
}

/**
 * SHA-256 of the image with only Authenticode's own edits removed: CheckSum
 * and security directory zeroed, certificate table dropped, padded to the
 * 8-byte boundary signtool pads to. A vendor file and our signed copy of it
 * hash equal; any other byte change does not.
 */
function unsignedImageSha256(bytes) {
  const pe = layout(bytes);
  if (!pe) fail();
  let image = Buffer.from(pe.size ? bytes.subarray(0, pe.offset) : bytes);
  if (pe.size && pe.offset + pe.size !== bytes.length) fail('Windows PE certificate table is not the image trailer');
  image.fill(0, pe.checksum, pe.checksum + 4);
  image.fill(0, pe.security, pe.security + 8);
  const padding = (8 - image.length % 8) % 8;
  if (padding) image = Buffer.concat([image, Buffer.alloc(padding)]);
  return crypto.createHash('sha256').update(image).digest('hex');
}

/** A signed copy whose only difference from the pinned original is our signature. */
function isSignedCopyOf(copied, original) {
  return layout(copied) !== null && layout(original) !== null && signatureSize(copied) > 0 &&
    unsignedImageSha256(copied) === unsignedImageSha256(original);
}

module.exports = {isPeFile, signatureSize, unsignedImageSha256, isSignedCopyOf, clearMissingCertificateTable};
