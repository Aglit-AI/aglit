'use strict';
const fs=require('node:fs'),path=require('node:path');
const {read,hash}=require('./pipeline-native-recovery-store.cjs');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const schema=require('../../packages/types/schema/pipeline-native-recovery-publication.schema.json');
function verify(proof,{root,jobId,source,verifyAssets=false}){
 validate(proof,schema);
 if(proof.jobId!==jobId||proof.source!==source||proof.verifiedAt<proof.startedAt||proof.verifiedAt>Date.now()+120000)throw Error('Original native publication binding changed');
 const worker=proof.workers[0],expected=require('./pipeline-public-worker-publication.cjs').workerBinding(root,'wrangler.toml');
 if(Object.entries(expected).some(([k,v])=>worker[k]!==v)||worker.completedAt<proof.startedAt||worker.completedAt>proof.verifiedAt)throw Error('Original native worker completion changed');
 if(verifyAssets){const assets=require('../../packages/public-api/infra/scripts/verify-remote-ui.cjs').snapshotRemoteUi(path.join(root,'packages/public-api/remote-access-dist'));
  if(assets.length!==proof.uiAssets.length||new Set(proof.uiAssets.map(a=>a.asset)).size!==assets.length||assets.some(a=>!proof.uiAssets.some(p=>p.asset===a.asset&&p.sha256===a.sha256)))throw Error('Original verified UI bytes changed');}return proof;
}
// Producer verifies compiled bytes and HTTPS before the committed-source archive
// can be retired. The retained private receipt is paired with this exact child's
// successful close; the reader does not invent a replacement compilation.
function writeProof(value,{root,file}){verify(value,{root,jobId:value.jobId,source:value.source,verifyAssets:true});fs.writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});}
function readProof(file,context){return verify(JSON.parse(read(file,1048576)),context);}
module.exports={writeProof,readProof};
