'use strict';
const path=require('node:path'),Module=require('node:module'),{execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');

// The immutable launcher materializes this scripts directory, but older launch
// profiles omit the identity reader and registry. Load their exact committed
// objects from this already verified generation; never fetch or alter its tree.
function assertOriginalAglePipelineIdentity(){
 const root=path.resolve(__dirname,'../../..');
 const git=args=>{
  const bytes=execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{
   cwd:root,timeout:15000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],
   env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'},
  });
  const text=bytes.toString('utf8');if(!Buffer.from(text).equals(bytes))throw Error('Committed identity encoding invalid');return text;
 };
 const commit=git(['rev-parse','--verify','HEAD^{commit}']).trim();
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Frozen native identity source required');
 const read=name=>git(['show',commit+':'+name]);
 const identity='packages/pipeline-app/src/original-agle-pipeline-identity.cjs';
 const registry=JSON.parse(read('packages/pipeline-app/data/managed-device-registry.json'));
 const loaded=new Module(path.join(root,identity));
 loaded.filename=path.join(root,identity);
 loaded.require=name=>{
  if(['node:path','node:os','node:crypto'].includes(name))return require(name);
  if(name==='../data/managed-device-registry.json')return registry;
  if(name==='../../../scripts/deploy/package-receipt-files.cjs')return files;
  throw Error('Unreviewed native identity dependency refused');
 };
 loaded._compile(read(identity),loaded.filename);
 if(git(['rev-parse','--verify','HEAD^{commit}']).trim()!==commit)throw Error('Frozen native identity source changed');
 return loaded.exports.assertOriginalAglePipelineIdentity();
}
module.exports={assertOriginalAglePipelineIdentity};
