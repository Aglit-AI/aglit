'use strict';
// Exact read-only first/cold factory checkpoint binding, shared by publication and final installer acceptance.
const c=require('../vm/mac/customer-factory-qualification/build-contract.cjs');
const {createHash}=require('node:crypto');
const desktopSchema=require('../../packages/host-app/electron/customer-mac-desktop-continuation-v3.schema.json');
const need=c.need;
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  need(!Array.isArray(value)); return '{' + Object.keys(value).sort().map(key => JSON.stringify(key)+':'+canonical(value[key])).join(',') + '}';
}
function nativePhysicalBinding(profile) {
  need(/^(?:Mac|MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(c.native('/usr/sbin/sysctl',['-n','hw.model'],3000)));
  const registry = c.native('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],3000);
  const values = [...registry.matchAll(/"IOPlatformUUID"\s*=\s*"([^"]+)"/g)]; need(values.length===1);
  const uuid=values[0][1].toLowerCase(); need(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uuid) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(uuid));
  return 'customer-mac:'+c.sha('aglit-customer-host-v1\0'+uuid+'\0'+profile);
}
function bindCheckpoint(checkpoint,observation,material,inputSha256,profile,installation) {
  c.validate(checkpoint,desktopSchema.$defs.checkpoint,0,desktopSchema);
  const b=checkpoint.binding,e=checkpoint.enrolled;
  need(observation.inputSha256===inputSha256 && observation.archiveSha256===material.archive.sha256 &&
    b.vmId===observation.vmId && b.restoreId===observation.restoreId && b.catalogSha256===inputSha256 &&
    b.factoryId===material.manifest.factoryId && b.workerSourceCommit===material.factorySourceCommit &&
    material.manifest.workerSourceCommit===b.workerSourceCommit && b.owner.uid===process.getuid() &&
    b.owner.installationId===installation && b.owner.hostBinding===nativePhysicalBinding(profile) &&
    canonical(e.binding)===canonical(b) && b.actualMac!==material.manifest.factoryMac &&
    b.cloneVZIdentifierSha256!==material.manifest.factoryVZIdentifierSha256 &&
    checkpoint.firstBoot.bootSessionUuid!==checkpoint.coldBoot.bootSessionUuid &&
    checkpoint.firstBoot.requestNonce!==checkpoint.coldBoot.requestNonce);
  const key=Buffer.from(e.sshHostPublicKey.split(' ')[1],'base64');
  need(key.length===51 && key.readUInt32BE(0)===11 && key.subarray(4,15).toString()==='ssh-ed25519' && key.readUInt32BE(15)===32 &&
    e.sshHostFingerprint==='SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,''));
  for (const boot of [checkpoint.firstBoot,checkpoint.coldBoot]) {
    need(boot.bindingSha256===c.sha(canonical(b)) && boot.vmId===b.vmId && boot.enrollmentNonce===b.enrollmentNonce &&
      boot.guestGeneratedUid===e.guestGeneratedUid && boot.actualMac===b.actualMac && boot.actualSerial===b.actualSerial &&
      boot.sshHostFingerprint===e.sshHostFingerprint && boot.workerSourceCommit===b.workerSourceCommit &&
      boot.consoleUser==='admin' && boot.consoleUid===501 && boot.aquaSession===true && boot.dockRunning===true && boot.finderRunning===true &&
      boot.secureToken==='enabled' && boot.volumeOwner==='yes' && boot.sipEnabled===true && boot.authenticatedRootEnabled===true && boot.gatekeeperEnabled===true);
  }
}
module.exports={bindCheckpoint};
