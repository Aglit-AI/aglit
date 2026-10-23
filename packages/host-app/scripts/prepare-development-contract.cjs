'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
/** Generate the current OpenAPI contract before native development compiles it. */
function prepareDevelopmentContract(){
 const host=path.resolve(__dirname,'..'),repo=path.resolve(host,'../..');
 const types=path.join(repo,'packages/types'),output=path.join(host,'.dev');
 fs.mkdirSync(output,{recursive:true});
 execFileSync(process.execPath,[path.join(repo,'scripts/sync/sync-runtime-api.js')],{cwd:repo,stdio:'inherit',windowsHide:true});
 const generated=path.join(types,'src/generated/runtime-api-types.ts');
 const compiled=path.join(types,'dist/generated/runtime-api-types.js');
 const stamp=path.join(output,'runtime-contract.json');
 const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const sourceSha256=hash(generated);
 let previous;try{previous=JSON.parse(fs.readFileSync(stamp,'utf8'));}catch{}
 if(previous?.sourceSha256===sourceSha256&&fs.existsSync(compiled)&&previous.compiledSha256===hash(compiled))return;
 const compiler=require.resolve('typescript/bin/tsc',{paths:[types,path.join(repo,'packages/desktop-app')]});
 execFileSync(process.execPath,[compiler,'-p',path.join(types,'tsconfig.json')],{cwd:repo,stdio:'inherit',windowsHide:true});
 if(hash(generated)!==sourceSha256)throw Error('Runtime schema changed during development preparation; retry from settled sources');
 fs.writeFileSync(stamp,JSON.stringify({sourceSha256,compiledSha256:hash(compiled)})+'\n');
}
module.exports=prepareDevelopmentContract;
if(require.main===module)prepareDevelopmentContract();
