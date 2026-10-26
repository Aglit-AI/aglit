'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {createRequire}=require('node:module');
const {compilePipelineConfig} = require('./package-pipeline-definition.cjs');
const root = path.resolve(__dirname, '../../..');
function yaml(directories=[]){
  const version=require('../package.json').dependencies?.yaml;
  if(typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version))throw Error('Pipeline yaml dependency requires an exact version');
  for(const load of [require,...directories.map(directory=>createRequire(path.join(directory,'package.json')))]){try{if(load('yaml/package.json').version===version)return load('yaml');}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}}
  throw Error('Install the declared yaml '+version+' pipeline dependency');
}
function decodePipelineYaml(bytes,parserDirectories=[]) {
  if (Buffer.byteLength(bytes) > 65536) throw Error('Pipeline config exceeds 64 KiB');
  const documents = yaml(parserDirectories).parseAllDocuments(bytes, {uniqueKeys:true, strict:true, version:'1.2'});
  if (documents.length !== 1 || documents[0].errors.length) throw Error('One valid pipeline YAML document required');
  return compilePipelineConfig(documents[0].toJS({maxAliasCount:0}));
}
function git(directory, args, trim=true) {
  const output=execFileSync('git', ['--no-optional-locks', ...args], {cwd:directory, encoding:'utf8',
    timeout:15000, maxBuffer:1024*1024, env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});return trim?output.trim():output;
}
function packageConfig(directory, packagePath, sourceCommit,parserDirectories=[]) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw Error('Immutable pipeline config source required');
  const file = path.posix.join(packagePath, '.aglit/pipelines.yaml');
  const entry = git(directory, ['ls-tree', sourceCommit, '--', file]);
  if (!entry) return null; // Only pre-migration source has no package config.
  if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) throw Error('Pipeline config must be a regular committed file');
  const bytes = git(directory, ['show', sourceCommit + ':' + file],false);
  return {...decodePipelineYaml(bytes,parserDirectories), file, sourceCommit,
    sha256:createHash('sha256').update(bytes).digest('hex')};
}
function publicationPolicy(directory,packagePath,sourceCommit,platform){
  if(!['mac','windows'].includes(platform)||!['packages/desktop-app','packages/host-app'].includes(packagePath)||!/^[a-f0-9]{40}$/.test(sourceCommit))throw Error('Fixed native package policy source required');
  const file=packagePath+'/.aglit/'+platform+'-publication-source-policy.json',entry=git(directory,['ls-tree',sourceCommit,'--',file]);
  if(!entry)return null;
  if(!/^100644 blob [a-f0-9]{40}\t/.test(entry))throw Error('Native publication policy must be a regular committed file');
  const bytes=git(directory,['show',sourceCommit+':'+file],false);if(Buffer.byteLength(bytes)>4096)throw Error('Bounded native publication policy required');
  const value=JSON.parse(bytes),schema=require('../../../scripts/deploy/package-'+platform+'-publication-source-policy.schema.json');
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...schema.required].sort().join(',')||value.version!==schema.properties.version.const||!schema.properties.policy.enum.includes(value.policy))throw Error('Invalid source-committed native publication policy');
  return {policy:value.policy,file,sha256:createHash('sha256').update(bytes).digest('hex')};
}
function macPublicationPolicy(directory,packagePath,sourceCommit){return publicationPolicy(directory,packagePath,sourceCommit,'mac');}
function windowsPublicationPolicy(directory,packagePath,sourceCommit){return publicationPolicy(directory,packagePath,sourceCommit,'windows');}
function cacheDirectory(config, branch = '') {
  let directory = config.cache.directory;
  if (directory === '~' || directory.startsWith('~/')) directory = path.join(os.homedir(), directory.slice(2));
  if (!path.isAbsolute(directory)) throw Error('Pipeline cache directory must be absolute or home-relative');
  return path.resolve(directory, ...(branch ? branch.split('/') : []));
}
module.exports = {decodePipelineYaml, packageConfig, cacheDirectory};
if(require.main===module){
  try{
    const args=process.argv.slice(2);
    if(args.length!==2||args[0]!=='--validate')throw Error('Usage: package-pipeline-config.cjs --validate <pipeline.yaml>');
    const plan=decodePipelineYaml(fs.readFileSync(path.resolve(args[1]),'utf8'));
    console.log(JSON.stringify({name:plan.config.name,commands:plan.nodes.length,branches:[...new Set(plan.nodes.map(node=>node.branch))],nodes:plan.nodes},null,2));
  }catch(error){console.error(error.message);process.exitCode=1;}
}

/** Adapt package-owned definitions to the installed runner's existing target
 * identity and storage. No queues, source directories, gates or receipts move. */
function targetPipeline(directory,target,sourceCommit,parserDirectories=[]){
  const plan=packageConfig(directory,target.package,sourceCommit,parserDirectories);
  if(!plan)return null; // Existing admitted pre-migration source stays runnable.
  const platform=target.platform||process.platform;
  const sourcePolicy=['packages/desktop-app','packages/host-app'].includes(target.package)?(platform==='darwin'?macPublicationPolicy(directory,target.package,sourceCommit):platform==='win32'?windowsPublicationPolicy(directory,target.package,sourceCommit):null):null;
  const branches=[...new Set(plan.nodes.filter(node=>!node.platform||node.platform===platform).map(node=>node.branch))];
  let branch=target.pipelineBranch;
  if(branch===undefined){
    const names=branches.filter(name=>name&&target.id.endsWith('-'+name));
    branch=names.length===1?names[0]:branches.length===1?branches[0]:undefined;
  }
  if(branch===undefined||!branches.includes(branch))throw Error('Select an explicit pipelineBranch for '+target.id);
  const nodes=plan.nodes.filter(node=>node.branch===branch);
  if(!nodes.length||nodes[0].workflow||nodes[0].stageId!=='build')throw Error('The installed package runner requires a leading build stage');
  const steps=nodes.map(node=>({id:node.key.split('/').at(-1),name:node.name,...(node.command?{script:node.command}:{agent:node.agent}),...(node.employeeId?{employeeId:node.employeeId,platform:node.platform}:{})}));
  const stages=[];
  function sequence(items,scope){for(const item of items){if(item.parallel){for(const [name,children]of Object.entries(item.parallel))sequence(children,scope?scope+'/'+name:name);}else if(scope===branch)stages.push({...item,workflows:item.workflows||[]});}}
  sequence(plan.config.stages,'');
  const dependencies=stages.some(stage=>stage.needs)?Object.fromEntries(nodes.map(node=>{
    if(node.needs.some(key=>!nodes.some(value=>value.key===key)))throw Error('Legacy package dependencies must remain in the selected original branch');
    return [node.key.split('/').at(-1),node.needs.map(key=>key.split('/').at(-1))];
  })):undefined;
  return {file:plan.file,sourceCommit,sha256:plan.sha256,branch,cache:plan.config.cache,selfUpdate:plan.config.selfUpdate,sourcePolicy:sourcePolicy?.policy??'latest-relevant',...(sourcePolicy?{sourcePolicyFile:sourcePolicy.file,sourcePolicySha256:sourcePolicy.sha256}:{}),steps,stages,...(dependencies?{dependencies}:{})};
}
module.exports.targetPipeline=targetPipeline;

module.exports.macPublicationPolicy=macPublicationPolicy;
module.exports.windowsPublicationPolicy=windowsPublicationPolicy;
