'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {StringDecoder} = require('node:string_decoder');
const files = require('./package-receipt-files.cjs');

// Only this fixed diagnostic can leave the Git process. A generic 128 can
// also mean a transport error, a missing ref, or a corrupt checkout.
const GITHUB_KEY_REFUSED = 'GitHub denied SSH access to the registered repository on this runner.';
function githubKeyRefused(error, stderr) {
  return error.packageCommandExitCode === 128 && error.packageCommandClosed === true &&
    !error.nativeClosureUnconfirmed && !error.capacityReason &&
    /^git@github\.com: Permission denied \(publickey\)\.\r?$/m.test(stderr);
}

/** Fetch updates only Git objects/refs. It is retryable synchronization, not a
 * package execution whose unknown outcome may prohibit another build/publish. */
async function refreshGitRepository({args, cwd, stateRoot, environment}) {
  const ref = Array.isArray(args) && typeof args[8] === 'string' && /^\+refs\/heads\/([A-Za-z0-9._/-]+):refs\/(?:remotes\/origin|heads)\/\1$/.exec(args[8]);
  const flags = Array.isArray(args) && args.slice(4,8).join(',');
  const external = flags === 'fetch,--no-tags,--no-recurse-submodules,origin' && args[2] === '--git-dir' &&
    /^external-repository-[a-f0-9]{32}\.git$/.test(path.relative(path.join(stateRoot,'repositories'),cwd)) &&
    ref && args[8] === '+refs/heads/'+ref[1]+':refs/heads/'+ref[1];
  if (!ref || ref[1].includes('..') || args.length !== 9 || args[0] !== '-c' || args[1] !== 'core.hooksPath=/dev/null' ||
      !['-C','--git-dir'].includes(args[2]) || args[3] !== cwd || flags !== 'fetch,--no-tags,--prune,origin' && !external)
    throw Error('Exact registered Pipeline Git refresh required');
  files.directory(cwd); files.directory(stateRoot, true);
  const id = crypto.createHash('sha256').update(JSON.stringify({command:'git',args,cwd})).digest('hex');
  const marker = path.join(stateRoot,'preparations',id+'.json'), previous = files.read(marker);
  let legacy;
  if (previous) {
    legacy = JSON.parse(previous.bytes);
    if (Object.keys(legacy).some(key => !['id','status','startedAt','completedAt'].includes(key)) || legacy.id !== id ||
        !['running','interrupted','succeeded','failed'].includes(legacy.status) || !Number.isFinite(Date.parse(legacy.startedAt)))
      throw Error('Original Git refresh marker differs');
  }
  const native = require('../../packages/pipeline-app/scripts/package-cd-storage.cjs');
  let stdout;
  // Independent package admissions fetch the same branch. Git can lose the
  // ref-update race, or its transport can close before the refs are updated.
  // Repeat only this idempotent fetch, after a positively closed Git process.
  for (let attempt = 0; ; attempt++) {
    const decoder = new StringDecoder('utf8');
    let output = '', stderr = '', bytes = 0;
    try {
      await native.run('git',args,{cwd,env:environment,stdio:'inherit',shell:false,windowsHide:true},native.configuration(cwd,stateRoot),undefined,
        (stream,data) => {
          if (stream === 'stderr') stderr = (stderr + data.toString('utf8')).slice(-8192);
          if (stream === 'stdout') { bytes += data.length; if (bytes <= 8*1024*1024) output += decoder.write(data); }
        },false);
    } catch (error) {
      if (githubKeyRefused(error, stderr)) {
        error.message = GITHUB_KEY_REFUSED;
        throw error;
      }
      const transient = /cannot lock ref .*is at [a-f0-9]+ but expected [a-f0-9]+|could not resolve (?:host|hostname)|connection (?:reset|timed out)|remote end hung up unexpectedly|early EOF|requested URL returned error: (?:429|50[0234])/i.test(stderr);
      if (![1, 128].includes(error.packageCommandExitCode) || !error.packageCommandClosed ||
          error.nativeClosureUnconfirmed || error.capacityReason || !transient) throw error;
      if (attempt >= 2) {
        error.message = 'Registered Git fetch still has a transport or ref-update conflict after retry';
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      continue;
    }
    if (bytes > 8*1024*1024) throw Error('Git refresh output exceeds its bound');
    stdout = output + decoder.end();
    break;
  }
  if (previous && ['running','interrupted'].includes(legacy.status)) {
    // Keep the unknown old occurrence intact. Only a positively completed fresh
    // fetch may retire its obsolete marker; never fabricate its exit/closure.
    files.unchanged(marker,previous);
    const archive = path.join(stateRoot,'preparations','retired-refreshes');
    await files.privateDirectory(archive);
    files.unchanged(marker,previous);
    fs.renameSync(marker,path.join(archive,id+'-'+crypto.randomUUID()+'.json'));
  }
  return stdout;
}
module.exports = {refreshGitRepository, githubKeyRefused, GITHUB_KEY_REFUSED};
