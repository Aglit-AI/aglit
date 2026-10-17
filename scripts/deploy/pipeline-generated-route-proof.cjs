'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),{createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const route='packages/public-api-client/src/generated-routes.ts',generator='scripts/sync/sync-public-api-types.js',schema='packages/types/schema/public-api.openapi.yaml',index='packages/public-api-client/src/index.ts';
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const git=(root,args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:4000000,stdio:['ignore','pipe','pipe']}).trim();
function regular(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.uid!==process.getuid())throw Error('Generated route custody unavailable');return s;}
function inspectGeneratedRoute(root,sha){
 if(!path.isAbsolute(root)||fs.realpathSync(root)!==root||!/^[a-f0-9]{40}$/.test(sha)||git(root,['rev-parse','HEAD'])!==sha)throw Error('Frozen route source required');
 git(root,['diff','--cached','--quiet']);
 const changed=git(root,['diff','--name-only','HEAD']).split('\n').filter(Boolean);
 if(!changed.length)return null;if(changed.length!==1||changed[0]!==route)throw Error('Authored source edits remain protected');
 const blob=name=>execFileSync('git',['show',sha+':'+name],{cwd:root,timeout:10000,maxBuffer:4000000,stdio:['ignore','pipe','pipe']});
 const program=blob(generator);
 // Only this reviewed generator may run with the closed, read-only ports below.
 if(digest(program)!=='16219fd95a1b9aa42f848ff1bf080297aa70c81e4cc6f9aa70d6db5cb6702802')throw Error('Frozen route generator is not qualified');
 const inputs=new Map([[path.join(root,schema),blob(schema)],[path.join(root,index),blob(index)]]);let expected;
 const localRequire=createRequire(path.join(root,'package.json')),yaml=localRequire('yaml');
 const writes=(file,bytes)=>{if(file===path.join(root,route))expected=Buffer.from(bytes);else if(![path.join(root,'packages/types/src/generated/public-api-types.ts'),path.join(root,index)].includes(file))throw Error('Unexpected generated route output');return false;};
 const readOnlyFs={existsSync:()=>true,mkdirSync:()=>{throw Error('No generator filesystem writes allowed');},readFileSync:(file,encoding)=>{const value=inputs.get(file);if(!value)throw Error('Unexpected generator input');return encoding?value.toString(encoding):value;}};
 const closedRequire=name=>name==='fs'?readOnlyFs:name==='path'?path:name==='yaml'?yaml:name==='./run-openapi-typescript'?{generateOpenApiTypescriptContent:()=>'',writeFileIfChanged:writes}:name==='../music/generate-contract.cjs'?{}:(()=>{throw Error('Unexpected generator dependency');})();
 vm.runInNewContext(program.toString('utf8'),{require:closedRequire,__dirname:path.join(root,'scripts/sync'),console:{log(){}},Buffer},{timeout:5000,filename:generator});
 const file=path.join(root,route),stat=regular(file),current=fs.readFileSync(file);
 if(!expected||!expected.equals(current))throw Error('Route bytes differ from frozen generator output');
 return {file,stat,current,original:blob(route)};
}
async function restoreGeneratedRoute({root,sha,lane,jobId,authorize}){
 const proof=inspectGeneratedRoute(root,sha);if(!proof)return false;
 if(!/^[a-f0-9-]{36}$/.test(jobId)||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,root,sha))throw Error('Owned native route lane required');
 const assertOwner=()=>{const file=path.join(lane,'.build-lock/owner.json'),s=regular(file),value=JSON.parse(fs.readFileSync(file));if(s.mode&0o077||value.jobId!==jobId||value.source!==sha||value.pid!==process.pid)throw Error('Another job owns generated route preparation');};
 assertOwner();await authorize();assertOwner();
 const fresh=inspectGeneratedRoute(root,sha);if(!fresh||fresh.stat.ino!==proof.stat.ino||fresh.stat.mtimeMs!==proof.stat.mtimeMs||fresh.stat.ctimeMs!==proof.stat.ctimeMs||!fresh.current.equals(proof.current))throw Error('Generated route changed before checkpoint');
 const parent=path.join(path.dirname(root),'generated-route-checkpoints');
 if(!fs.existsSync(parent))fs.mkdirSync(parent,{mode:0o700});const st=fs.lstatSync(parent);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(parent)!==parent||st.uid!==process.getuid()||st.mode&0o077)throw Error('Private route checkpoint directory required');
 const checkpoint=path.join(parent,jobId);fs.mkdirSync(checkpoint,{mode:0o700});
 fs.writeFileSync(path.join(checkpoint,'generated-routes.ts'),proof.current,{flag:'wx',mode:0o600});
 fs.writeFileSync(path.join(checkpoint,'receipt.json'),JSON.stringify({version:1,source:sha,jobId,generatedSha256:digest(proof.current),originalSha256:digest(proof.original)})+'\n',{flag:'wx',mode:0o600});
 assertOwner();await authorize();assertOwner();
 const now=regular(proof.file);if(now.ino!==proof.stat.ino||now.mtimeMs!==proof.stat.mtimeMs||now.ctimeMs!==proof.stat.ctimeMs||!fs.readFileSync(proof.file).equals(proof.current)||git(root,['rev-parse','HEAD'])!==sha)throw Error('Route changed after checkpoint');
 const temporary=proof.file+'.pipeline-'+jobId;fs.writeFileSync(temporary,proof.original,{flag:'wx',mode:proof.stat.mode&0o777});fs.renameSync(temporary,proof.file);git(root,['diff','--quiet','HEAD']);return true;
}
module.exports={inspectGeneratedRoute,restoreGeneratedRoute};
