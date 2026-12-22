'use strict';
// Dependency-free admission: inspect only catalogued public artwork, never user data.
// Every store image names the real app capture it frames; an image without one is refused.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..', 'images');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function record(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    throw Error('Invalid screenshot ' + label);
}
function text(value, maximum, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\x00-\x1f\x7f]/.test(value))
    throw Error('Invalid screenshot ' + label);
}
function read(relative, maximum) {
  if (typeof relative !== 'string' || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(relative) || relative.split('/').some(part => part === '.' || part === '..'))
    throw Error('Image path must stay inside images/');
  const file = path.join(root, relative), entry = fs.lstatSync(file);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size > maximum || fs.realpathSync(file) !== file)
    throw Error('Expected a bounded regular image-pack file: ' + relative);
  return fs.readFileSync(file);
}
const groups = {
  'ios-iphone': {store: 'apple', appId: '6754395814'},
  'ios-ipad': {store: 'apple', appId: '6754395814'},
  'mac': {store: 'apple', appId: '6754395814'},
  'android-phone': {store: 'google-play', appId: 'ai.aglit.mobile'},
  'android-tablet-7': {store: 'google-play', appId: 'ai.aglit.mobile'},
  'android-tablet-10': {store: 'google-play', appId: 'ai.aglit.mobile'},
  'windows-desktop': {store: 'microsoft', appId: '9NXF276M579P'},
};
function dimensions(group, width, height, colorType) {
  if (group === 'windows-desktop') return width >= 1366 && height >= 768;
  if (group.startsWith('android-')) return Math.min(width, height) >= 320 && Math.max(width, height) <= 3840 && (width * 16 === height * 9 || width * 9 === height * 16);
  if ([4, 6].includes(colorType)) return false;
  const size = width + 'x' + height;
  if (group === 'ios-iphone') return ['1320x2868', '2868x1320', '1290x2796', '2796x1290'].includes(size);
  if (group === 'ios-ipad') return ['2732x2048', '2048x2732'].includes(size);
  return ['2880x1800', '2560x1600', '1440x900', '1280x800'].includes(size);
}
function prepareScreenshotPack() {
  const catalog = JSON.parse(read('catalog.json', 128 * 1024));
  record(catalog, ['version', 'artworkKind', 'targets'], 'catalog');
  if (catalog.version !== 1 || catalog.artworkKind !== 'framed-real-captures' || !Array.isArray(catalog.targets) || !catalog.targets.length || catalog.targets.length > 32)
    throw Error('Invalid screenshot catalog version or targets');
  const ids = new Set(), destinations = new Set(), images = new Map();
  const targets = catalog.targets.map(target => {
    record(target, ['id', 'store', 'appId', 'locale', 'group', 'images'], 'target');
    text(target.id, 80, 'target ID');
    if (!/^[a-z0-9-]+$/.test(target.id) || ids.has(target.id)) throw Error('Duplicate or invalid screenshot target ID');
    ids.add(target.id);
    const destination = groups[target.group];
    if (!destination || target.store !== destination.store || target.appId !== destination.appId) throw Error('Unknown screenshot store destination');
    if (target.locale !== 'en-US') throw Error('Unsupported screenshot locale');
    const destinationKey = target.group + '/' + target.locale;
    if (destinations.has(destinationKey)) throw Error('Duplicate screenshot destination');
    destinations.add(destinationKey);
    if (!Array.isArray(target.images) || !target.images.length || target.images.length > 10) throw Error('Expected one to ten ordered screenshots');
    const files = new Set(), hashes = new Set();
    const ordered = target.images.map(image => {
      record(image, ['file', 'capture', 'captureSha256', 'headline', 'caption', 'web'], 'image');
      text(image.headline, 80, 'headline');
      text(image.caption, 200, 'caption');
      if (typeof image.file !== 'string' || !image.file.endsWith('.png') || files.has(image.file)) throw Error('Duplicate or invalid screenshot PNG');
      files.add(image.file);
      function pngInfo(file) {
        let info = images.get(file);
        if (info) return info;
        if (images.size >= 128) throw Error('Screenshot pack exceeds image limit');
        const bytes = read(file, 50 * 1024 * 1024);
        if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || bytes.toString('ascii', 12, 16) !== 'IHDR')
          throw Error('Invalid PNG header: ' + file);
        info = {sha256: hash(bytes), bytes: bytes.length, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25]};
        images.set(file, info);
        return info;
      }
      const capture = image.capture;
      if (typeof capture !== 'string' || !/^captures\/.+\.png$/.test(capture)) throw Error('Store image needs a real app capture: ' + image.file);
      if (pngInfo(capture).sha256 !== image.captureSha256) throw Error('Stale app capture: ' + capture);
      if (image.web !== undefined) {
        record(image.web, ['file', 'sourceSha256'], 'web preview');
        if (image.web.sourceSha256 !== image.captureSha256 || image.web.file !== capture.replace(/\.png$/, '.webp'))
          throw Error('Stale or invalid web preview source: ' + capture);
        const bytes = read(image.web.file, 5 * 1024 * 1024);
        if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP')
          throw Error('Invalid WebP preview: ' + image.web.file);
      }
      const info = pngInfo(image.file);
      if (hashes.has(info.sha256)) throw Error('Duplicate screenshot content in group: ' + target.group);
      hashes.add(info.sha256);
      if (!dimensions(target.group, info.width, info.height, info.colorType)) throw Error('Image dimensions/alpha do not match group: ' + image.file);
      return {file: image.file, headline: image.headline, caption: image.caption, ...info};
    });
    const value = {...target, images: ordered};
    return {...value, digest: hash(JSON.stringify(value))};
  });
  return {version: 1, sourceCommit: process.env.AGLIT_PIPELINE_SOURCE_COMMIT || null, artworkKind: catalog.artworkKind,
    nativeAcceptance: false, uniqueImages: images.size, digest: hash(JSON.stringify(targets)), targets};
}
if (require.main === module) {
  try { process.stdout.write(JSON.stringify(prepareScreenshotPack(), null, 2) + '\n'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {prepareScreenshotPack};
