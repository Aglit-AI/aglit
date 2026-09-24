const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { extensionRevisionCount, managedExtensionVersion, stageManagedExtension } = require('./managed-chrome-extension-version.cjs');
test('same extension is reproducible; changed extension advances; archived Mac and Windows agree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-release-'));
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const git = args => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const commit = () => { git(['add', '.']); git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture']); };
  try {
    git(['init']); fs.mkdirSync(path.join(repo, 'packages/chrome-extension'), {recursive:true});
    fs.writeFileSync(path.join(repo, 'packages/chrome-extension/manifest.json'), JSON.stringify({version:'1.2.60',key:'preserved-key'}));
    fs.writeFileSync(path.join(repo, 'packages/chrome-extension/background.js'), 'first'); commit();
    const first = stageManagedExtension({repoRoot:repo,destination:path.join(root,'first'),revisionCount:extensionRevisionCount(repo)});
    fs.writeFileSync(path.join(repo,'unrelated.txt'),'app change'); commit();
    assert.equal(stageManagedExtension({repoRoot:repo,destination:path.join(root,'same'),revisionCount:extensionRevisionCount(repo)}),first);
    fs.writeFileSync(path.join(repo,'packages/chrome-extension/background.js'),'second'); commit();
    const count=extensionRevisionCount(repo);
    assert.equal(managedExtensionVersion('1.2.60',count),'1.2.60.2');
    fs.rmSync(path.join(repo,'.git'),{recursive:true});
    for(const platform of ['mac','windows']) {
      const destination=path.join(root,platform);
      assert.equal(stageManagedExtension({repoRoot:repo,destination,revisionCount:count}),'1.2.60.2');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'manifest.json'))),{version:'1.2.60.2',key:'preserved-key'});
      assert.equal(fs.readFileSync(path.join(destination,'background.js'),'utf8'),'second');
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo,'packages/chrome-extension/manifest.json'))).version,'1.2.60');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
test('invalid and exhausted Chrome versions fail before deployment',()=>{
  for(const count of ['0','-1','1.5','65536','garbage']) assert.throws(()=>managedExtensionVersion('1.2.60',count));
  assert.throws(()=>managedExtensionVersion('1.2.60.1','2'));
  assert.equal(managedExtensionVersion('1.2.60','65535'),'1.2.60.65535');
});
