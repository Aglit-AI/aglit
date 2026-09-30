const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { copyRuntimeDependencies } = require('./tool-runtime-dependencies.cjs');
const repo = path.resolve(__dirname, '../..');

test('Google Sheets evidence workbook runs outside the repository without node_modules', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-google-tool-'));
  try {
    const src = path.join(repo, 'packages/default-workspace/src/tools/custom_web_google_sheets');
    const ts = require('typescript');
    for (const name of ['evidence-workbook', 'evidence-conversion']) {
      const source = fs.readFileSync(path.join(src, name + '.ts'), 'utf8');
      fs.writeFileSync(path.join(tmp, name + '.js'), ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 }
      }).outputText);
    }
    fs.cpSync(path.join(repo, 'packages/sdk/dist'), path.join(tmp, 'sdk'), {recursive: true});
    fs.writeFileSync(path.join(tmp, 'sdk/package.json'), '{"type":"commonjs"}');
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
    copyRuntimeDependencies(src, tmp);
    assert.equal(fs.existsSync(path.join(tmp, 'node_modules')), false);
    const code = `import {buildEvidenceWorkbook} from './evidence-workbook.js';
      import {auditConvertedEvidence} from './evidence-conversion.js';
      import fs from 'node:fs';
      import {createRequire} from 'node:module';
      if(typeof createRequire(import.meta.url)('./sdk/local-http-client.js').createLocalHttpClient !== 'function')throw Error('isolated SDK failed');
      fs.writeFileSync('proof.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZAAAAABJRU5ErkJggg==','base64'));
      const input={expected_item_ids:['sample'],columns:['Result'],rows:[{item_id:'sample',outcome:'observed',observation:'sample',values:['valid'],image_path:process.cwd()+'/proof.png'}]};
      const r=buildEvidenceWorkbook(input);
      if(r.rowCount!==1||r.imageCount!==1||fs.readFileSync(r.filePath).subarray(0,2).toString()!=='PK')throw Error('invalid workbook');
      if(!auditConvertedEvidence(input, fs.readFileSync(r.filePath)).convertedProofsVerified)throw Error('isolated conversion audit failed');
      fs.unlinkSync(r.filePath);console.log('isolated workbook passed');`;
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: tmp, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8'
    });
    assert.match(result, /isolated workbook passed/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('invalid dependency names fail before packaging', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'invalid-tool-deps-'));
  try {
    fs.writeFileSync(path.join(tmp, 'runtime-dependencies.json'), '["../outside"]');
    assert.throws(() => copyRuntimeDependencies(tmp, tmp), /Invalid tool runtime/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});


test('undeclared imports fail before vendor output, including dynamic imports and require', () => {
  for (const statement of ["import {XMLParser} from 'fast-xml-parser';", "import('fast-xml-parser');", "require('fast-xml-parser');", "export {XMLParser} from 'fast-xml-parser';"]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'undeclared-tool-deps-'));
    try {
      fs.writeFileSync(path.join(tmp, 'runtime-dependencies.json'), '[]');
      fs.writeFileSync(path.join(tmp, 'main.js'), "import fs from 'node:fs';\n" + statement);
      assert.throws(() => copyRuntimeDependencies(tmp, tmp), /Undeclared tool runtime dependency "fast-xml-parser"/);
      assert.equal(fs.existsSync(path.join(tmp, 'vendor')), false);
    } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
  }
});
