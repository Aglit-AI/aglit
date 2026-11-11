const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = path.join(__dirname, 'package-commands.cjs');
function admission(result) {
  const calls = [];
  const module = {exports:{}};
  const requireModule = name => {
    if (name === 'node:child_process') return {
      execFileSync:(file,args)=> {calls.push({kind:'welcome',file,args});return '';},
      spawnSync:(file,args)=> {calls.push({kind:'admission',file,args});return result;},
      spawn:()=> {throw Error('No native child may start before admission');},
    };
    if (name.startsWith('node:')) return require(name);
    return new Proxy({}, {get:()=>()=> {throw Error('No version allocation or package mutation before admission');}});
  };
  vm.runInNewContext(fs.readFileSync(source,'utf8'),{
    module,exports:module.exports,require:requireModule,__dirname,__filename:source,
    process:{env:{},platform:'darwin',execPath:process.execPath,argv:['node',source,'build','--android']},
    console,
  });
  return {main:module.exports.main,calls};
}
test('disk admission preserves exit 75 for scheduler deferral before any package work',async()=>{
  const f = admission({status:75,signal:null});
  await assert.rejects(f.main(),error=> error.exitCode === 75);
  assert.deepEqual(f.calls.map(call=>call.kind),['welcome','admission']);
  assert.ok(f.calls[1].args.includes('--label'));
  assert.ok(f.calls[1].args.includes('mobile-package-build'));
});
test('real admission failures and interrupted starts remain failures',async()=>{
  for(const result of [{status:1,signal:null},{status:null,signal:'SIGTERM'},{status:75,error:Error('spawn failed')}]){
    const f = admission(result);
    await assert.rejects(f.main(),error=> error.exitCode !== 75);
    assert.deepEqual(f.calls.map(call=>call.kind),['welcome','admission']);
  }
});

test('native iOS uses the Podfile.lock layout and Android keeps isolated dependencies', () => {
  const root = path.resolve(__dirname, '../../..');
  const file = path.join(root, 'scripts/deploy/package-build-dependencies.cjs');
  const pkg = path.join(root, 'packages/mobile-app');
  const module = { exports: {} };
  const installs = [];
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, __dirname: path.dirname(file),
    process: { platform: 'darwin', execPath: process.execPath, env: { AGLIT_PACKAGE_CD_SOURCE_COMMIT: 'a'.repeat(40) } },
    require(name) {
      if (name === 'node:child_process') return { spawnSync: (_file, args) => { installs.push(args); return { status: 0 }; } };
      if (name === './native-package-manager.cjs') return { nativePackageManager: () => ({ executable: 'pnpm', args: [] }) };
      return require(name);
    },
  });
  module.exports.ensurePackageDependencies(pkg, { nativeIos: true });
  module.exports.ensurePackageDependencies(pkg);
  assert.deepEqual(installs.map(args => Array.from(args).filter(arg => arg.startsWith('--node-linker='))), [
    ['--node-linker=hoisted'], ['--node-linker=isolated'],
  ]);
  assert.ok(installs.every(args => args.includes('--frozen-lockfile')));
});
