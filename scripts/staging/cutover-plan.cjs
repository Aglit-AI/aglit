'use strict';

// The Pipeline serializes this preflight into its existing original-host SSH
// channel. Keep dependencies local to the function.
function readCutoverPlan(state) {
  const fs=require('node:fs'),path=require('node:path');
  function read(file) {
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const stat=fs.fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||stat.mode&0o077||stat.size>1024*1024||fs.realpathSync(file)!==file)throw Error('Original private Staging cutover input required');
      return JSON.parse(fs.readFileSync(fd,'utf8'));
    } finally { fs.closeSync(fd); }
  }
  const plan=read(path.join(state,'open-orange-cutover.json'));
  const fields=['accountSha256','candidateSourceSha','captureName','endpoint','previousArtifactSha256','previousSourceSha','version'];
  if(Object.keys(plan).sort().join()!==fields.join()||plan.version!==1||
    !/^[a-f0-9]{40}$/.test(plan.previousSourceSha)||!/^[a-f0-9]{40}$/.test(plan.candidateSourceSha)||
    !/^[a-f0-9]{64}$/.test(plan.previousArtifactSha256)||!/^[a-f0-9]{64}$/.test(plan.accountSha256)||
    !/^consistent-[1-9][0-9]{0,8}$/.test(plan.captureName)||
    !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:[1-9][0-9]{1,4}$/.test(plan.endpoint))
    throw Error('Invalid original Staging cutover approval');
  const current=fs.realpathSync(path.join(state,'current')),slot=path.basename(current);
  if(!['a','b'].includes(slot)||path.dirname(current)!==path.join(state,'releases'))throw Error('Original active Staging slot required');
  const prior=read(path.join(state,'server-install-'+slot,'installation.json'));
  if(prior.serverRuntime!=='miniflare'||prior.sourceSha!==plan.previousSourceSha||prior.artifactSha256!==plan.previousArtifactSha256)
    throw Error('Staging release changed since cutover approval');
  return plan;
}
module.exports={readCutoverPlan};
