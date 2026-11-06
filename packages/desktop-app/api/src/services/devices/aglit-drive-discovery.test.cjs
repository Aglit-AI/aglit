'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {promisify}=require('node:util'),exec=promisify(require('node:child_process').execFile);
const {createDriveDiscovery,windowsFunctions}=require('./aglit-drive-discovery.cjs');
const {folderSyncRoot,legacyFolderSyncRoot}=require('./folder-sync-storage.cjs');
async function fixture(t){const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'aglit-drive-')));t.after(()=>fs.rm(home,{recursive:true,force:true}));return home;}
const ready=async()=>({stdout:JSON.stringify({status:'ready'})});
test('unsupported platforms perform no filesystem or OS setup',async()=>{
 const setup=createDriveDiscovery({platform:'linux',fs:new Proxy({},{get(){throw Error('unexpected filesystem work');}}),run:()=>{throw Error('unexpected process');}});
 assert.equal((await setup()).status,'skipped');
});
test('legacy sync data moves before discovery; concurrent profiles register once',async t=>{
 const home=await fixture(t),legacy=legacyFolderSyncRoot(home);await fs.mkdir(legacy,{recursive:true});await fs.writeFile(path.join(legacy,'retained.automerge'),'history');
 const before=await fs.stat(path.join(legacy,'retained.automerge'));let calls=0;
 const setup=createDriveDiscovery({home,platform:'darwin',run:async(exe,args,options)=>{
  calls++;assert.equal(exe,'/usr/bin/osascript');assert.equal(options.env.AGLIT_DRIVE_ROOT,folderSyncRoot(home));
  assert.equal(await fs.readFile(path.join(folderSyncRoot(home),'retained.automerge'),'utf8'),'history');
  assert.equal((await fs.stat(path.join(folderSyncRoot(home),'retained.automerge'))).ino,before.ino);return ready();
 }});
 await Promise.all([setup(),setup()]);await setup();assert.equal(calls,1);
});
test('conflicting storage roots preserve both and never register',async t=>{
 const home=await fixture(t);await fs.mkdir(legacyFolderSyncRoot(home),{recursive:true});await fs.mkdir(folderSyncRoot(home),{recursive:true});
 await fs.writeFile(path.join(legacyFolderSyncRoot(home),'a'),'original');await fs.writeFile(path.join(folderSyncRoot(home),'b'),'visible');
 const setup=createDriveDiscovery({home,platform:'darwin',run:()=>{throw Error('must not run');}});
 await assert.rejects(setup(),/Both sync directories/);
 assert.equal(await fs.readFile(path.join(legacyFolderSyncRoot(home),'a'),'utf8'),'original');
 assert.equal(await fs.readFile(path.join(folderSyncRoot(home),'b'),'utf8'),'visible');
});
test('OS setup can retry without losing sync data',async t=>{
 const home=await fixture(t);let calls=0;
 const setup=createDriveDiscovery({home,platform:'darwin',run:async()=>{if(++calls===1)throw Error('native unavailable');return ready();}});
 await assert.rejects(setup(),/native unavailable/);assert.equal((await setup()).status,'ready');assert.equal(calls,2);
});
test('paths are environment data rather than executable script text',async t=>{
 const dir=await fixture(t),home=path.join(dir,"person's home");await fs.mkdir(home);
 await createDriveDiscovery({home,platform:'darwin',run:async(exe,args,options)=>{
  assert.equal(options.env.AGLIT_DRIVE_ROOT,folderSyncRoot(home));assert.ok(!args.join(' ').includes(home));
  assert.equal(options.env.OPENAI_API_KEY,undefined);return ready();
 }})();
});
test('linked storage roots are refused before OS changes',{skip:process.platform==='win32'},async t=>{
 const home=await fixture(t),other=path.join(home,'other');await fs.mkdir(other);await fs.mkdir(path.dirname(folderSyncRoot(home)),{recursive:true});
 await fs.symlink(other,folderSyncRoot(home),'dir');
 await assert.rejects(createDriveDiscovery({home,platform:'darwin',run:()=>{throw Error('must not run');}})(),/Original Aglit Drive/);
});
test('native Finder aliases are idempotent and preserve the original directory',{skip:process.platform!=='darwin'},async t=>{
 const home=await fixture(t);await fs.mkdir(path.join(home,'Desktop'));
 const first=await createDriveDiscovery({home,platform:'darwin'})();
 assert.equal(first.status,'ready');assert.equal(first.action,'created');const before=await fs.stat(folderSyncRoot(home));
 const second=await createDriveDiscovery({home,platform:'darwin'})();
 assert.equal(second.action,'unchanged');assert.equal((await fs.stat(folderSyncRoot(home))).ino,before.ino);
});
test('a user Desktop file is preserved, with a Home alias fallback',{skip:process.platform!=='darwin'},async t=>{
 const home=await fixture(t);await fs.mkdir(path.join(home,'Desktop'));const file=path.join(home,'Desktop','Aglit Drive');await fs.writeFile(file,'user-owned');
 const result=await createDriveDiscovery({home,platform:'darwin'})();
 assert.equal(result.status,'ready');assert.equal(result.shortcut,path.join(home,'Aglit Drive'));
 assert.equal(await fs.readFile(file,'utf8'),'user-owned');
});
test('native Windows drive and shortcut selection preserves collisions',{skip:process.platform!=='win32'},async t=>{
 const home=await fixture(t),script=windowsFunctions+"\n$root = $env:AGLIT_TEST_ROOT\n$targets = @{S='\\Device\\Occupied';A='\\Device\\AlsoOccupied'}\n$chosen = Select-AglitDrive 'C:\\Expected' {param($l) $targets[$l]} {param($l) if ($l -eq 'G') {'User label'}}\nif ($chosen -ne 'V') { throw 'Occupied drive or existing label was stolen' }\n$targets.S = '\\??\\C:\\Expected'\nif ((Select-AglitDrive 'C:\\Expected' {param($l) $targets[$l]} {param($l) $null}) -ne 'S') { throw 'Existing mapping was not reused' }\n$file = Join-Path $root 'Aglit Drive.lnk'\n$first=Set-AglitShortcut $file $root ''\n$second=Set-AglitShortcut $file $root ''\n$collision=Set-AglitShortcut $file 'C:\\Different' ''\nif ($first -ne 'created' -or $second -ne 'unchanged' -or $collision -ne 'collision') { throw 'Shortcut custody failed' }\n\n$startupFile = Join-Path $root 'startup.lnk'\n$subst = Join-Path $env:SystemRoot 'System32\\subst.exe'\n$initialArgs = 'A: \"' + $root + '\"'\n$newArgs = 'S: \"' + $root + '\"'\nif ((Set-AglitStartupShortcut $startupFile $subst $initialArgs $root) -ne 'created') {throw 'Startup creation failed'}\nif ((Set-AglitStartupShortcut $startupFile $subst $newArgs $root) -ne 'updated') {throw 'Owned startup did not follow fallback letter'}\nif ((Set-AglitStartupShortcut $startupFile $subst ('G: \"C:\\Other\"') 'C:\\Other') -ne 'collision') {throw 'Foreign startup overwritten'}\n@{status='passed'}|ConvertTo-Json -Compress\n";
 const result=await exec(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_TEST_ROOT:home},windowsHide:true,timeout:20000});
 assert.equal(JSON.parse(result.stdout).status,'passed');
});

test('Darwin without a desktop interpreter does not create storage',{skip:process.platform!=='darwin'},async()=>{
 const setup=createDriveDiscovery({fs:{access:async()=>{throw Error('unavailable');}},migrate:async()=>{throw Error('must not migrate');},run:async()=>{throw Error('must not run');}});
 assert.equal((await setup()).reason,'no-native-desktop');
});
