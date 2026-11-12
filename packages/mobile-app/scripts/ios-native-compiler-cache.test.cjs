'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module');
const macTest=(name,fn)=>test(name,{skip:process.platform!=='darwin'},fn);
function fixture(nativeInventory){
 const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ios-shared-compiler-'));fs.chmodSync(home,0o700);
 const a=path.join(home,'source-a/ios'),b=path.join(home,'source-b/ios'),runtime=path.join(home,'runtime'),xcode=path.join(home,'xcodebuild');for(const p of [a,b,runtime])fs.mkdirSync(p,{recursive:true,mode:0o700});fs.writeFileSync(xcode,'fixture');let version='Xcode 27.1';
 const entry=path.join(__dirname,'ios-native-compiler-cache.cjs'),m=new Module(entry,module);m.filename=entry;m.paths=module.paths;const normal=m.require.bind(m);
 m.require=n=>n==='node:os'?{...os,homedir:()=>home}:n==='node:child_process'?{execFileSync(command,args){
  if(command===xcode||command==='xcodebuild')return version;
  if(args.includes('--find'))return xcode;
  if(args.includes('--show-sdk-build-version'))return '24B1';
  if(args.includes('--show-sdk-version'))return '27.1';
  if(args.join(' ')==='simctl list runtimes --json')return JSON.stringify({runtimes:[{isAvailable:true,identifier:'com.apple.CoreSimulator.SimRuntime.iOS-27-1',version:'27.1',buildversion:'24B1',bundlePath:runtime,runtimeRoot:runtime}]});
  if(args.join(' ')==='simctl runtime list --json')return '{}';
  throw Error('Unexpected fixture command');
 },spawnSync: nativeInventory || ((command,args,options) => command==='/usr/bin/du'
  ? require('node:child_process').spawnSync(command,args,options) : {status:1,stdout:'',stderr:''})}:normal(n);
 m._compile(fs.readFileSync(entry,'utf8'),entry);return {home,a,b,api:m.exports,version:v=>version=v,root:path.join(home,'.aglit-ai/pipelines/cache/ios-native-compiler'),clean:()=>fs.rmSync(home,{recursive:true,force:true})};
}
macTest('different source snapshots reuse one cache and one exclusive lock',()=>{const f=fixture();try{
 const a=f.api.acquireCompilerCache(f.a);fs.writeFileSync(path.join(a.directory,'warm-object'),'retained');assert.throws(()=>f.api.acquireCompilerCache(f.b),/EEXIST/);a.close();const b=f.api.acquireCompilerCache(f.b);assert.equal(b.directory,a.directory);assert.equal(fs.readFileSync(path.join(b.directory,'warm-object'),'utf8'),'retained');b.close();assert.equal(fs.existsSync(path.join(f.a,'build')),false);assert.equal(fs.existsSync(path.join(f.b,'build')),false);
}finally{f.clean();}});
macTest('toolchain count is bounded across source snapshots, with no overflow directory',()=>{const f=fixture();try{
 for(const [source,version]of [[f.a,'Xcode A'],[f.b,'Xcode B']]){f.version(version);f.api.acquireCompilerCache(source).close();}
 f.version('Xcode C');assert.throws(()=>f.api.acquireCompilerCache(f.a),/toolchain slots full/);assert.equal(fs.readdirSync(f.root).length,2);assert.equal(fs.existsSync(path.join(f.root,'.compiler-lock')),false);
}finally{f.clean();}});
macTest('a symlinked cache ancestor is refused',()=>{const f=fixture();try{fs.mkdirSync(path.join(f.home,'.aglit-ai'),{mode:0o700});const foreign=path.join(f.home,'foreign');fs.mkdirSync(foreign,{mode:0o700});fs.symlinkSync(foreign,path.join(f.home,'.aglit-ai/pipelines'));assert.throws(()=>f.api.acquireCompilerCache(f.a),/owned native compiler directory/);assert.deepEqual(fs.readdirSync(foreign),[]);}finally{f.clean();}});
macTest('changed lock bytes stay protected on close',()=>{const f=fixture();try{const cache=f.api.acquireCompilerCache(f.a),owner=path.join(f.root,'.compiler-lock/owner.json');fs.writeFileSync(owner,'changed');assert.throws(()=>cache.close(),/owner changed/);assert.equal(fs.readFileSync(owner,'utf8'),'changed');}finally{f.clean();}});

macTest('a closed owner is archived only after the real cache inventory is idle', () => {
 const {execFileSync,spawnSync}=require('node:child_process');
 const f=fixture(spawnSync);
 try {
  const first=f.api.acquireCompilerCache(f.a);
  first.close();
  const lock=path.join(f.root,'.compiler-lock');
  fs.mkdirSync(lock,{mode:0o700});
  const pid=Number(execFileSync(process.execPath,['-p','process.pid'],{encoding:'utf8'}));
  const owner=JSON.stringify({version:1,kind:'ios-native-compiler-cache',pid,source:f.a,directory:first.directory,startedAt:Date.now()});
  fs.writeFileSync(path.join(lock,'owner.json'),owner,{mode:0o600});
  const dependency=path.join(first.directory,'warm-object');
  fs.writeFileSync(dependency,'cached');
  const handle=fs.openSync(dependency,'r');
  try {
   assert.throws(()=>f.api.acquireCompilerCache(f.b),/EEXIST/);
   assert.equal(fs.readFileSync(path.join(lock,'owner.json'),'utf8'),owner);
  } finally {fs.closeSync(handle);}
  const next=f.api.acquireCompilerCache(f.b);
  assert.equal(next.directory,first.directory);
  assert.equal(fs.readFileSync(dependency,'utf8'),'cached');
  const parent=path.dirname(f.root);
  const archived=fs.readdirSync(parent).find(name=>name.startsWith('closed-compiler-lock-'));
  assert.equal(fs.readFileSync(path.join(parent,archived,'lock/owner.json'),'utf8'),owner);
  next.close();
 } finally {f.clean();}
});

macTest('an existing legacy compiler reservation cannot be bypassed by the shared pool',()=>{const f=fixture();try{const legacy=path.join(f.a,'build/local-compiler/.compiler-lock');fs.mkdirSync(legacy,{recursive:true,mode:0o700});fs.writeFileSync(path.join(legacy,'owner.json'),'original');assert.throws(()=>f.api.acquireCompilerCache(f.a),/source-local compiler owner must settle/);assert.equal(fs.existsSync(f.root),false);assert.equal(fs.readFileSync(path.join(legacy,'owner.json'),'utf8'),'original');}finally{f.clean();}});

macTest('Xcode CAS reuses a bounded private toolchain path and refuses links',()=>{const f=fixture();try{
 const first=f.api.acquireCompilerCache(f.a);
 const args=first.nativeCacheArguments();
 const dir=path.join(first.directory,'CompilationCache.noindex');
 assert(args.includes('COMPILATION_CACHE_ENABLE_CACHING=YES'));
 assert(args.includes('COMPILATION_CACHE_LIMIT_SIZE=5368709120'));
 assert(args.includes('COMPILATION_CACHE_CAS_PATH='+dir));
 assert.equal(fs.lstatSync(dir).mode & 0o777,0o700);
 first.close();
 const second=f.api.acquireCompilerCache(f.b);
 assert.deepEqual(second.nativeCacheArguments(),args);
 fs.rmdirSync(dir);
 fs.symlinkSync(f.a,dir);
 assert.throws(()=>second.nativeCacheArguments(),/owned native compiler directory/);
 second.close();
}finally{f.clean();}});

macTest('older Xcode keeps the ccache path',()=>{const f=fixture();try{
 f.version('Xcode 16.4');
 const cache=f.api.acquireCompilerCache(f.a);
 assert.deepEqual(cache.nativeCacheArguments(),[]);
 cache.close();
}finally{f.clean();}});

macTest('shared budget counts DerivedData and preserves open data and the warm CAS',()=>{
 const {spawnSync}=require('node:child_process');
 const f=fixture((command,args,options)=>{
  if(command!=='/usr/bin/du')return spawnSync(command,args,options);
  const stdout=args.slice(1).map(directory=>{
   const gib=fs.existsSync(path.join(directory,'Build/Intermediates.noindex'))?13:4;
   return `${gib*1024**2}\t${directory}\n`;
  }).join('');
  return {status:0,stdout,stderr:''};
 });
 try{
  const first=f.api.acquireCompilerCache(f.a);
  const args=first.nativeCacheArguments();
  const cas=args.find(arg=>arg.startsWith('COMPILATION_CACHE_CAS_PATH=')).split('=')[1];
  const intermediates=path.join(first.directory,'Build/Intermediates.noindex');
  fs.mkdirSync(intermediates,{recursive:true});
  const held=path.join(intermediates,'held-object');fs.writeFileSync(held,'in use');
  const fd=fs.openSync(held,'r');
  try{
   first.close();
   assert.ok(fs.existsSync(held));
  }finally{fs.closeSync(fd);}
  const second=f.api.acquireCompilerCache(f.b);
  assert.equal(second.directory,first.directory);
  assert.equal(fs.existsSync(intermediates),false);
  assert.ok(fs.existsSync(cas));
  second.close();
 }finally{f.clean();}
});
