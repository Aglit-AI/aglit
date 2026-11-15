'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

const phase = process.argv[2];
if (process.argv.length !== 3 || !['review','publish','deploy'].includes(phase)) throw Error('Expected review, publish, or deploy phase');
if (process.platform !== 'darwin') throw Error('Chrome extension preparation requires the configured macOS runner');
const cache = process.env.AGLIT_PIPELINE_CACHE_DIRECTORY || path.join(os.homedir(),'.aglit-ai/pipelines/chrome-extension');
if (!path.isAbsolute(cache)) throw Error('Absolute Pipeline cache required');
const source = process.env.AGLIT_PIPELINE_SOURCE_COMMIT || execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
if (!/^[a-f0-9]{40}$/.test(source)) throw Error('Pipeline source commit required');
const packageDirectory = path.resolve(__dirname,'..');
const actual = execFileSync('git',['rev-parse','HEAD'],{cwd:packageDirectory,encoding:'utf8'}).trim();
if (actual !== source) throw Error('Preparation source differs from the admitted Pipeline source');
const admitted = Boolean(process.env.AGLIT_PIPELINE_SOURCE_COMMIT);
if (admitted) {
  const inputs = ['packages/chrome-extension','scripts/deploy/prepare-chrome-extension-submission.cjs','scripts/deploy/chrome-webstore-release.cjs',
    'docs/chrome-extension/HOW-TO-PUBLISH-CHROME-EXTENSION.md','assets/icons/icon-128x128.png',
    'packages/store-screenshots/images/catalog.json','packages/store-screenshots/images/apple/mac'];
  const dirty = execFileSync('git',['status','--porcelain=v1','--untracked-files=normal','--',...inputs],
    {cwd:path.resolve(packageDirectory,'../..'),encoding:'utf8'}).trim();
  if (dirty) throw Error('Admitted Chrome pipeline inputs contain working-tree changes');
}
const runId = process.env.AGLIT_PIPELINE_RUN_ID || 'local';
if (!/^[A-Za-z0-9_-]{1,160}$/.test(runId)) throw Error('Invalid Pipeline run ID');
const outputs = path.join(cache,'outputs'); fs.mkdirSync(outputs,{recursive:true,mode:0o700});
const index = path.join(outputs,'run-'+runId+'-'+source+'.json');
if (phase === 'deploy') {
  if (!admitted || !process.env.AGLIT_PIPELINE_RUN_ID) throw Error('Chrome deployment requires an admitted Pipeline run');
  const {candidate} = JSON.parse(fs.readFileSync(index,'utf8'));
  if (typeof candidate !== 'string' || path.dirname(path.dirname(candidate)) !== outputs ||
      path.basename(candidate) !== 'pipeline-candidate.json') throw Error('Expected the exact prepared Chrome candidate');
  const prior = JSON.parse(fs.readFileSync(candidate,'utf8'));
  if (prior.phase !== 'review' || prior.runId !== runId || prior.sourceCommit !== source)
    throw Error('Prepared Chrome candidate belongs to another Pipeline run');
  console.log(JSON.stringify({candidate,sourceCommit:source,runId,version:prior.version,archiveSha256:prior.archiveSha256}));
  execFileSync(process.execPath,[path.resolve(packageDirectory,'../../scripts/deploy/chrome-webstore-release.cjs'),candidate],{stdio:'inherit'});
  process.exit(0);
}
const output = path.join(outputs,phase+'-'+runId+'-'+crypto.randomUUID());
const command = path.resolve(packageDirectory,'../../scripts/deploy/prepare-chrome-extension-submission.cjs');
execFileSync(process.execPath,[command,output],{stdio:'inherit'});
const artifacts = JSON.parse(fs.readFileSync(path.join(output,'candidate.json'),'utf8'));
const receipt = {kind:'aglit-chrome-pipeline-candidate-v1',phase,sourceCommit:source,sourceState:admitted?'admitted':'working-tree',runId,...artifacts};
fs.writeFileSync(path.join(output,'pipeline-candidate.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({candidate:path.join(output,'pipeline-candidate.json'),phase,sourceCommit:source,
  sourceState:receipt.sourceState,runId,version:receipt.version,contentDigest:receipt.contentDigest,archiveSha256:receipt.archiveSha256}));
if (phase === 'review' && admitted && process.env.AGLIT_PIPELINE_RUN_ID) {
  fs.writeFileSync(path.join(output,'prepared.json'),JSON.stringify({candidate:path.join(output,'pipeline-candidate.json')}),{flag:'wx',mode:0o600});
  fs.renameSync(path.join(output,'prepared.json'),index);
}
