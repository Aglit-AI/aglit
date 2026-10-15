'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
if(path.resolve(process.env.EAS_BUILD_WORKINGDIR||'')!==root||!/^[a-f0-9-]{36}$/.test(process.env.EAS_BUILD_ID||''))throw Error('Compiler cache requires a bound cloud build');
const cachePath=path.join(os.homedir(),'Library/Caches/aglit-ios-compiler-v2');
if(process.argv[2]==='prepare'){
 const hash=crypto.createHash('sha256');
 for(const name of ['pnpm-lock.yaml','packages/mobile-app/ios/Podfile.lock','packages/mobile-app/eas.json','packages/mobile-app/scripts/build-unsigned-ios.cjs']){
  hash.update(name+'\0');hash.update(fs.readFileSync(path.join(root,name)));
 }
 for(const [cmd,args] of [['xcodebuild',['-version']],['ccache',['--version']]])hash.update(execFileSync(cmd,args,{encoding:'utf8'}));
 const prefix='aglit-ios-compiler-v2-'+hash.digest('hex')+'-';
 // Provider entries are immutable: save every successful build under a fresh
 // key and restore the latest compatible prefix instead of freezing the first.
 fs.mkdirSync(cachePath,{recursive:true});
 execFileSync('set-env',['CCACHE_DIR',cachePath],{stdio:'inherit'});
 for(const [name,value] of Object.entries({prefix,key:prefix+process.env.EAS_BUILD_ID,path:cachePath}))execFileSync('set-output',[name,value],{stdio:'inherit'});
}else if(process.argv[2]==='verify'){
 if(process.env.CCACHE_DIR!==cachePath)throw Error('Compiler cache path changed');
 const stats=execFileSync('ccache',['--print-stats'],{encoding:'utf8'});
 const files=Number(stats.match(/^files_in_cache\s+(\d+)$/m)?.[1]||0);
 if(files===0)throw Error('Compiler cache contains no reusable objects; refusing to persist an empty entry');
 console.log(JSON.stringify({compilerCache:{files,path:cachePath}}));
}else throw Error('Unknown compiler cache operation');
