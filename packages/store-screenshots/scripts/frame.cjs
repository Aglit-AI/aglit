'use strict';
// Frame real app captures for the stores: white canvas, one headline, one sentence, the
// capture scaled proportionally with rounded corners. It never draws or edits app pixels.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..', 'images');
const georgia = '/System/Library/Fonts/Supplemental/Georgia Bold.ttf';
const helvetica = '/System/Library/Fonts/Helvetica.ttc';
const canvases = {
  'ios-iphone': {width: 1320, height: 2868, headline: 70, caption: 40, top: 120, imageTop: 370, imageWidth: 1130, bottom: 90, radius: 48},
  'android-phone': {width: 1080, height: 1920, headline: 56, caption: 32, top: 80, imageTop: 262, imageWidth: 960, bottom: 60, radius: 36},
  'mac': {width: 1440, height: 900, headline: 42, caption: 20, top: 26, imageTop: 118, imageWidth: 1240, bottom: 24, radius: 14},
};
const magick = args => execFileSync('magick', args, {encoding: 'utf8'}).trim();
function frame(group, image) {
  const c = canvases[group];
  if (!c) throw Error('No frame defined for group: ' + group);
  const source = path.join(root, image.capture), target = path.join(root, image.file);
  const [w, h] = magick(['identify', '-format', '%w %h', source]).split(' ').map(Number);
  const room = c.height - c.imageTop - c.bottom;
  const scale = Math.min(c.imageWidth / w, room / h);
  const width = Math.round(w * scale), height = Math.round(h * scale);
  const x = Math.round((c.width - width) / 2);
  const y = c.imageTop + Math.round((room - height) / 2);
  for (const [text, font, size] of [[image.headline, georgia, c.headline], [image.caption, helvetica, c.caption]]) {
    const measured = Number(magick(['-font', font, '-pointsize', String(size), 'label:' + text, '-format', '%w', 'info:']));
    if (measured > c.width - 80) throw Error('Text does not fit on one line: ' + text);
  }
  fs.mkdirSync(path.dirname(target), {recursive: true});
  const corners = `roundrectangle 0,0 ${width - 1},${height - 1} ${c.radius},${c.radius}`;
  magick(['-size', `${c.width}x${c.height}`, 'xc:white',
    '(', source, '-resize', `${width}x${height}!`, '-alpha', 'set',
    '(', '-size', `${width}x${height}`, 'xc:black', '-fill', 'white', '-draw', corners, ')',
    '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', ')',
    '-compose', 'over', '-geometry', `+${x}+${y}`, '-composite',
    '-fill', 'none', '-stroke', '#d4d4d4', '-strokewidth', '1',
    '-draw', `roundrectangle ${x},${y} ${x + width - 1},${y + height - 1} ${c.radius},${c.radius}`,
    '-stroke', 'none', '-fill', 'black', '-gravity', 'north',
    '-font', georgia, '-pointsize', String(c.headline), '-annotate', `+0+${c.top}`, image.headline,
    '-font', helvetica, '-pointsize', String(c.caption), '-annotate', `+0+${c.top + Math.round(c.headline * 1.35)}`, image.caption,
    '-alpha', 'off', '-depth', '8', '-strip', 'PNG24:' + target]);
  return {file: image.file, width: c.width, height: c.height, scale: Number(scale.toFixed(3))};
}
if (require.main === module) {
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'catalog.json'), 'utf8'));
  for (const target of catalog.targets) for (const image of target.images) console.log(JSON.stringify(frame(target.group, image)));
}
