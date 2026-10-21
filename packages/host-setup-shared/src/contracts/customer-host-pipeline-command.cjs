'use strict';
const {createHash}=require('node:crypto');
/** Stable tuple shared by the guest queue and physical host. A digest is evidence, never authority. */
function pipelineHostCommandDigest(command){
 const a=command?.authorization,r=command?.admission;
 if(!a||!r||r.kind!=='command')throw Error('Exact physical pipeline command required');
 const tuple=[command.receiptId,a.id,a.sourceDeviceId,a.sourcePipelineId,a.repositoryUrl,a.branch,a.configPath,a.workspaceId,a.actorEmail,a.sourceKeyFingerprint,a.targetDeviceId,a.createdAt,r.pipelineId,r.runId,r.sourceAttemptId,r.nodeKey,r.sourceCommit,r.configRevision,'command',r.command,r.scriptSha256];
 if(tuple.some(value=>typeof value!=='string'||!value||value.length>8192||/[\x00-\x1f\x7f]/.test(value))||Buffer.byteLength(JSON.stringify(tuple))>32768)throw Error('Bounded physical pipeline command binding required');
 return createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
}
module.exports={pipelineHostCommandDigest};
