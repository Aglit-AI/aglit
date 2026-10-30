'use strict';
// Re-admits an existing genuine factory qualification. Never boots or creates a
// second factory qualification, and never promotes its false runtime-ready flags.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const c=require('../vm/mac/customer-factory-qualification/build-contract.cjs');
const inputSchema=require('./customer-mac-factory-publication-input.schema.json');
const {bindCheckpoint}=require('./customer-mac-factory-checkpoint.cjs');
const canonical=require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs').canonical;
function admit(directory,expected){
 c.need(process.platform==='darwin'&&process.arch==='arm64'&&path.dirname(directory)===path.join(os.homedir(),'.aglit-ai/pipelines/artifacts')&&/^customer-factory-qualification-[a-f0-9-]{36}$/.test(path.basename(directory)));
 const custody=new c.Custody();try{
  custody.directory(directory,true);
  const raw=name=>custody.small(custody.file(path.join(directory,name),65536,true));
  const observationRaw=raw('qualification-observation.json'),observation=c.parse(observationRaw.toString('utf8'));
  const completionRaw=raw('qualification-completion.json'),completion=c.parse(completionRaw.toString('utf8'));
  c.validate(observation,inputSchema.$defs.observation,0,inputSchema);c.validate(completion,inputSchema.$defs.completion,0,inputSchema);
  c.need(completion.observationSha256===c.sha(observationRaw));
  const buildInput=c.buildInput(raw('qualification-build-input.json').toString('utf8'));
  const buildReceipt=c.result(c.parse(raw('qualification-build-receipt.json').toString('utf8')),'receipt');
  const app=path.join(directory,'Aglit AI.app'),resources=path.join(app,'Contents/Resources'),profile=path.join(directory,'native-profile');
  for(const folder of [app,path.join(app,'Contents'),resources,profile])custody.directory(folder);
  c.need(buildInput.candidateDirectory===directory&&buildReceipt.sourceCommit===buildInput.toolingSourceCommit&&path.resolve(buildReceipt.signedApp)===app);
  const materialRaw=custody.small(custody.file(path.join(resources,'customer-mac-factory-qualification.json'),65536));
  const material=c.materialInput(materialRaw.toString('utf8'));
  c.need(material.kind==='aglit-customer-mac-shared-admin-qualification-input-v1'&&c.sha(materialRaw)===buildInput.materialSha256&&buildReceipt.materialSha256===buildInput.materialSha256&&material.archive.sha256===buildReceipt.archiveSha256);
  const checkpointRaw=custody.small(custody.file(path.join(profile,'customer-mac-factory-v1',observation.restoreId,'first-desktop.json'),65536,true));
  c.need(c.sha(checkpointRaw)===observation.checkpointSha256);
  const installation=custody.small(custody.file(path.join(profile,'customer-local-owner/installation-id'),37,true)).toString('utf8');
  c.need(installation.length===37&&installation.endsWith('\n'));
  bindCheckpoint(c.parse(checkpointRaw.toString('utf8')),observation,material,buildInput.materialSha256,profile,installation.slice(0,-1));
  // These are source/factory dependencies, not the newly installed host's source.
  // The final installer creates its own clone. Its native checkpoint is a
  // distinct admitted observation, never the earlier qualification clone's ID.
  c.need(material.archive.sha256===expected.archiveSha256&&typeof expected.checkpointSha256==='string'&&/^[a-f0-9]{64}$/.test(expected.checkpointSha256));
  const asar=custody.file(path.join(resources,'app.asar'),1024**3);c.need(custody.hash(asar)===buildReceipt.asarSha256);
  c.native('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R',c.publisher,app]);
  c.signedPublisherHelper(path.join(app,'Contents/MacOS/Aglit AI'));
  const helpers=['customer-tart-channel','customer-mac-vnc-client','customer-guest-desktop-observer','customer-tart-lifetime'];
  for(const name of helpers){const file=custody.file(path.join(resources,name),1048576);c.need(custody.hash(file)===buildReceipt.helpers[name].sha256&&file.size===buildReceipt.helpers[name].bytes);if(name==='customer-tart-lifetime')c.signedCurrentLifetimeHelper(file.file);else c.signedHelper(file.file);}
  custody.stable();
  return{kind:'aglit-existing-native-factory-dependency-v1',observationSha256:c.sha(observationRaw),completionSha256:c.sha(completionRaw),checkpointSha256:observation.checkpointSha256,runtimeCheckpointSha256:expected.checkpointSha256,archiveSha256:material.archive.sha256,qualificationSource:buildReceipt.sourceCommit,materialSha256:buildInput.materialSha256,signedAsarSha256:buildReceipt.asarSha256,dependencySha256:c.sha(canonical({observation,completion,buildInput,buildReceipt,checkpointSha256:observation.checkpointSha256}))};
 }finally{custody.close();}
}
module.exports={admit};
