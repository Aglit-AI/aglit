'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const {compilePipelineConfig} = require('../src/pipeline-config.cjs');
const root = path.resolve(__dirname, '../../..');
const yaml = () => createRequire(path.join(root, 'package.json'))('yaml');
function decodePipelineYaml(bytes) {
  if (Buffer.byteLength(bytes) > 65536) throw Error('Pipeline config exceeds 64 KiB');
  const documents = yaml().parseAllDocuments(bytes, {uniqueKeys:true, strict:true, version:'1.2'});
  if (documents.length !== 1 || documents[0].errors.length) throw Error('One valid pipeline YAML document required');
  return compilePipelineConfig(documents[0].toJS({maxAliasCount:0}));
}
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {cwd:directory, encoding:'utf8',
    timeout:15000, maxBuffer:1024*1024, env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}}).trim();
}
function packageConfig(directory, packagePath, sourceCommit) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw Error('Immutable pipeline config source required');
  const file = path.posix.join(packagePath, '.aglit/pipelines.yaml');
  const entry = git(directory, ['ls-tree', sourceCommit, '--', file]);
  if (!entry) return null; // Only pre-migration source has no package config.
  if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) throw Error('Pipeline config must be a regular committed file');
  const bytes = git(directory, ['show', sourceCommit + ':' + file]);
  return {...decodePipelineYaml(bytes), file, sourceCommit,
    sha256:createHash('sha256').update(bytes).digest('hex')};
}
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
