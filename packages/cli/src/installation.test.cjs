const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('Mac Launch Services returns the original-user app PID, not open or another profile', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-launch-')));
  try {
    const root = path.join(home, 'Library/Application Support/Aglit Computer Use');
    const profile = path.join(root, 'profile');
    const executable = path.join(root, 'runtimes/fixture/Aglit AI.app/Contents/MacOS/Aglit AI');
    fs.mkdirSync(profile, {recursive:true, mode:0o700}); fs.chmodSync(root, 0o700);
    fs.mkdirSync(path.dirname(executable), {recursive:true}); fs.writeFileSync(executable, 'fixture');
    fs.writeFileSync(path.join(root, 'installation.json'), JSON.stringify({kind:'aglit-computer-use-installation-v1', root, profile, executable, sha256:'a'.repeat(64)}));
    let inventory = 0;
    const native = (program) => {
      if (program === '/bin/ps') {
        inventory++;
        return `12 999 ${executable}\n13 501 /another/Aglit AI\n` + (inventory > 1 ? `42 501 ${executable}\n` : '');
      }
      return '';
    };
    const module = {exports:{}};
    const context = {module, exports:module.exports, Buffer, console, process:{platform:'darwin',env:{PATH:'/usr/bin'},getuid:()=>501},
      require(name) {
        if (name === 'node:os') return {...os,homedir:()=>home};
        if (name === 'node:child_process') return {...require(name),execFileSync:native};
        return require(name);
      }};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'installation.cjs'),'utf8'),context);
    assert.equal(module.exports.start().pid,42);
    assert.equal(inventory,2);
  } finally { fs.rmSync(home,{recursive:true,force:true}); }
});
