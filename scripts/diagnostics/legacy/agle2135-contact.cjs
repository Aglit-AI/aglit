const sharp = require('sharp');
const fs = require('node:fs');
const root = '/Users/admin/Library/Application Support/Aglit AI';
const session = '9d679336-a1c0-4ceb-9349-122b7bf08b08';
const global = `${root}/sessions/${session}/browsers/694852496/live-stream/browser/694852496/`;
const agent = `${root}/agents/aglit-agle-agent/sessions/${session}/`;
const frames = [
  ['1. Typed once - 06:25:01 UTC', global + 'frame-1788762301893-sudk3c.png'],
  [
    '2. Double-click selection - 06:25:30 UTC',
    agent + 'browsers/694852299/screenshots/view-1788762330305.png',
  ],
  ['3. After Ctrl+C then End - 06:26:01 UTC', global + 'frame-1788762361571-rrkw05.png'],
  [
    '4. After Ctrl+V - 06:26:03 UTC',
    agent + 'browsers/694852299/screenshots/view-1788762363908.png',
  ],
];
(async () => {
  const layers = [];
  for (let i = 0; i < frames.length; i++) {
    const [label, path] = frames[i],
      top = 90 + i * 270;
    layers.push({
      input: Buffer.from(
        `<svg width="1100" height="35"><text x="12" y="26" font-family="sans-serif" font-size="22">${label}</text></svg>`
      ),
      left: 0,
      top,
    });
    layers.push({
      input: await sharp(path)
        .extract({ left: 445, top: 345, width: 370, height: 50 })
        .resize(1036, 140)
        .png()
        .toBuffer(),
      left: 12,
      top: top + 40,
    });
    layers.push({
      input: await sharp(path)
        .extract({ left: 240, top: 555, width: 960, height: 72 })
        .png()
        .toBuffer(),
      left: 12,
      top: top + 185,
    });
  }
  const ids = [
    '7a151cd1-343f-4f33-a597-45bddd2b8e75',
    '4a587120-f9c4-490c-8a96-58fb474d3aa6',
    '1da4f17f-1c87-47fb-9d4b-c7ccd1a17a2c',
  ];
  const names = fs.readdirSync(agent + 'tool-use');
  const records = ids.map(id => {
    const name = names.find(n => n.endsWith(id + '.json'));
    return { file: name, record: JSON.parse(fs.readFileSync(agent + 'tool-use/' + name, 'utf8')) };
  });
  fs.writeFileSync(
    agent + 'artifacts/agle2135-original-action-evidence.json',
    JSON.stringify(records, null, 2)
  );
  let yy = 1195;
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  for (const { file, record } of records) {
    const txt =
      file + '\n' + JSON.stringify(record.request) + '\n' + JSON.stringify(record.response);
    const lines = txt.match(/.{1,112}/g).slice(0, 16);
    const svg =
      '<svg width="1100" height="310">' +
      lines
        .map(
          (s, i) =>
            `<text x="12" y="${18 + i * 18}" font-family="monospace" font-size="13">${esc(s)}</text>`
        )
        .join('') +
      '</svg>';
    layers.push({ input: Buffer.from(svg), left: 0, top: yy });
    yy += 320;
  }
  const out = agent + 'artifacts/agle2135-clipboard-contact-with-actions.png';
  fs.mkdirSync(agent + 'artifacts', { recursive: true });
  await sharp({ create: { width: 1100, height: yy, channels: 4, background: '#ffffff' } })
    .composite([
      {
        input: Buffer.from(
          '<svg width="1100" height="80"><text x="12" y="28" font-family="sans-serif" font-size="23">AGLE-2135: chronological crops from the real Windows stream</text><text x="12" y="58" font-family="sans-serif" font-size="17">console.aglit.ai | Eglit | tab 694852496 | Original action records below</text></svg>'
        ),
        left: 0,
        top: 0,
      },
      ...layers,
    ])
    .png()
    .toFile(out);
  console.log(out);
})();
