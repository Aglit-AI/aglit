const fs = require('fs');
const path = require('path');

const esmDir = path.join(__dirname, '..', 'dist', 'esm');
fs.mkdirSync(esmDir, { recursive: true });
fs.writeFileSync(path.join(esmDir, 'package.json'), JSON.stringify({ type: 'module' }) + '\n');

const outputRoot = path.resolve(__dirname, '..', 'dist');
const sourceRoot = path.resolve(__dirname, '..', 'src');
for (const directory of [outputRoot, esmDir]) {
  for (const name of fs.readdirSync(directory)) {
    const match = /^(.*?)(?:\.d\.ts|\.js)(?:\.map)?$/.exec(name);
    if (!match || fs.existsSync(path.join(sourceRoot, match[1] + '.ts'))) continue;
    const file = path.join(directory, name);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
}
