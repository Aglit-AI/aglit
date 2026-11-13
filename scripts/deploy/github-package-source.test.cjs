'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const sourceFile=path.join(__dirname,'github-package-release.cjs');
const body=fs.readFileSync(sourceFile,'utf8');
const implementation=body.slice(body.indexOf('function latestSourceAdmission('),body.indexOf('\nfunction sourceInspectionInput('));
const identity=require('../../packages/pipeline-app/src/device-pipeline-repository.cjs').repositoryIdentity;
function fixture(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-source-guard-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const work=path.join(directory,'work'),remote=path.join(directory,'remote.git'),runner=path.join(directory,'runner');
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 fs.mkdirSync(work);git(work,'init','-b','master');git(work,'config','user.email','test@example.invalid');git(work,'config','user.name','Test');
 fs.writeFileSync(path.join(work,'input'),'first');git(work,'add','input');git(work,'commit','-m','first');
 const source=git(work,'rev-parse','HEAD');git(directory,'clone','--bare',work,remote);git(directory,'clone',remote,runner);
 git(runner,'remote','set-url','origin','git@github.com:Aglit-AI/monorepo.git');
 git(runner,'config','url.'+remote+'.insteadOf','git@github.com:Aglit-AI/monorepo.git');
 return {directory,work,remote,runner,git,source};
}
function load(f,options={}){
 let assertions=0,apiCalls=0;const commands=[];
 const admission={assertUnchanged(){assertions++;if(options.revoke)throw Error('revoked');}};
 const context={process,Error,Set,JSON,Boolean,command(program,args,opts){
  commands.push(args);assert.equal(opts.env.GIT_TERMINAL_PROMPT,'0');
  if(program==='ssh'){assert.deepEqual(Array.from(args),['-G','github-aglit-monorepo']);return options.sshConfig||'hostname github.com\nuser git\nport 22\n';}
  assert.equal(program,'git');
  // get-url expands insteadOf; return the configured repository identity while
  // actual ls-remote/fetch use the local bare remote through Git's rewrite.
  if(args.includes('get-url'))return options.origin||'git@github.com:Aglit-AI/monorepo.git';
  return execFileSync(program,args,{...opts,cwd:f.runner,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 },need(value,message){assert.ok(value,message);},api(){apiCalls++;return {ref:'refs/heads/master',object:{type:'commit',sha:f.source}};},SOURCE_REPO:'Aglit-AI/monorepo',require(name){
  if(name==='./pipeline-publication-source-admission.cjs')return {isAdmittedPipelinePublication(candidate,pkg,platform,source){return candidate===admission&&pkg==='desktop-app'&&platform==='mac'&&source===f.source;}};
  if(name.endsWith('device-pipeline-repository.cjs'))return {repositoryIdentity:identity};
  throw Error('Unexpected dependency '+name);
 }};
 vm.createContext(context);vm.runInContext(implementation+'\nthis.check=latestSourceAdmission;',context);
 return {run(candidate=admission){context.check('desktop-app','mac',f.source,candidate);},get apiCalls(){return apiCalls;},get assertions(){return assertions;},commands};
}
test('admitted native publication reads current master through existing Git with no GitHub CLI login',t=>{
 const f=fixture(t),g=load(f);g.run();assert.equal(g.apiCalls,0);assert.ok(g.assertions>=3);assert.equal(g.commands.filter(args=>args.includes('ls-remote')).length,2);
});
test('admitted source can finish after an ancestral master advance without altering frozen checkout',t=>{
 const f=fixture(t),before=f.git(f.runner,'rev-parse','HEAD'),index=fs.readFileSync(path.join(f.runner,'.git/index'));
 const fetch=path.join(f.runner,'.git/FETCH_HEAD');fs.writeFileSync(fetch,'retained fetch receipt\n');
 fs.writeFileSync(path.join(f.work,'input'),'next');f.git(f.work,'commit','-am','next');f.git(f.work,'push',f.remote,'master');
 const g=load(f);g.run();assert.equal(g.apiCalls,0);assert.equal(f.git(f.runner,'rev-parse','HEAD'),before);assert.deepEqual(fs.readFileSync(path.join(f.runner,'.git/index')),index);assert.equal(fs.readFileSync(fetch,'utf8'),'retained fetch receipt\n');
});
test('rewritten master cannot authorize an unrelated admitted source',t=>{
 const f=fixture(t);f.git(f.work,'checkout','--orphan','replacement');f.git(f.work,'commit','--allow-empty','-m','unrelated');f.git(f.work,'push','--force',f.remote,'HEAD:master');
 assert.throws(()=>load(f).run(),/release-source-superseded/);
});
test('wrong repository and revoked capability fail before publication',t=>{
 const f=fixture(t);assert.throws(()=>load(f,{origin:'git@github.com:other/repository.git'}).run(),/release-head-unavailable/);assert.throws(()=>load(f,{revoke:true}).run(),/revoked/);
});
test('existing deploy-key SSH alias must resolve to GitHub git on port 22',t=>{
 const f=fixture(t),origin='git@github-aglit-monorepo:Aglit-AI/monorepo.git';
 const g=load(f,{origin});g.run();assert.equal(g.apiCalls,0);assert.ok(g.commands.some(args=>args[0]==='-G'));
 for(const sshConfig of ['hostname other.example\nuser git\nport 22\n','hostname github.com\nuser other\nport 22\n','hostname github.com\nuser git\nport 2222\n'])assert.throws(()=>load(f,{origin,sshConfig}).run(),/release-head-unavailable/);
});
test('unbranded admission retains existing GitHub source check',t=>{
 const f=fixture(t),g=load(f);g.run({assertUnchanged(){}});assert.equal(g.apiCalls,1);assert.equal(g.commands.length,0);
});
