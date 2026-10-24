'use strict';
// Real dependency CLI -> pnpm prebuild -> native command observer. The fixture
// substitutes only the heavy child, so no install, live lease or build runs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const storage=require('../../packages/pipeline-app/scripts/package-cd-storage.cjs');
const {commandFailurePhase}=require('../../packages/pipeline-app/scripts/package-cd.cjs');
const fixture=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'aglit-dependency-capacity-'));
async function check(name,source,mode,expected){
 const cwd=path.join(fixture,name),scripts=path.join(cwd,'scripts/deploy'),pkg=path.join(cwd,'packages/desktop-app');fs.mkdirSync(scripts,{recursive:true});fs.mkdirSync(pkg,{recursive:true});
 fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({name:'capacity-fixture',private:true}));
 fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@aglit-ai/desktop-app',scripts:{prebuild:'node ../../scripts/deploy/package-build-dependencies.cjs',build:'node -e "throw Error(\'build must not run\')"'}}));
 fs.writeFileSync(path.join(scripts,'package-build-dependencies.cjs'),source);
 fs.copyFileSync(path.join(root,'scripts/deploy/native-package-manager.cjs'),path.join(scripts,'native-package-manager.cjs'));
 fs.writeFileSync(path.join(scripts,'with-heavy-deploy-lease.js'),`if(process.env.AGLIT_CAPACITY_FIXTURE_MODE!=='ordinary-error')console.error(JSON.stringify({kind:'heavy-deploy-disk-capacity-v1',state:'waiting',capacityReason:'admission-busy',packageCommandStarted:false}));if(process.env.AGLIT_CAPACITY_FIXTURE_MODE==='stale-frame')console.error('unrelated later failure');process.exit(process.env.AGLIT_CAPACITY_FIXTURE_MODE==='ordinary-error'?1:75);`);
 const output=[];let failure;try{await storage.run('pnpm',['--dir',pkg,'run','build'],{cwd,stdio:'inherit',env:{...process.env,AGLIT_CAPACITY_FIXTURE_MODE:mode}},{stateDirectory:cwd,releasePipelineDirectory:cwd,artifactDirectory:cwd},undefined,(stream,bytes)=>output.push({stream,text:bytes.toString()}),false);}catch(e){failure=e;}
 assert(failure,'Fixture must fail without building');assert.equal(failure.packageCommandStarted,true);assert.equal(failure.packageCommandClosed,true);assert.equal(Boolean(failure.nativeClosureUnconfirmed),false);
 const phase=commandFailurePhase(failure,'build','building');assert.equal(phase,expected,JSON.stringify(output));
 return{name,phase,capacityReason:failure.capacityReason||null,exitCode:failure.packageCommandExitCode,packageCommandStarted:failure.packageCommandStarted,packageCommandClosed:failure.packageCommandClosed};
}
(async()=>{try{
 const baseline=execFileSync('git',['show','82f143c97:scripts/deploy/package-build-dependencies.cjs'],{cwd:root,encoding:'utf8'}),fixed=fs.readFileSync(path.join(root,'scripts/deploy/package-build-dependencies.cjs'),'utf8');
 const results=[];results.push(await check('baseline-actual-failure',baseline,'capacity','build-failed'));results.push(await check('closed-capacity-waits',fixed,'capacity','waiting'));results.push(await check('ordinary-error-remains-failed',fixed,'ordinary-error','build-failed'));results.push(await check('stale-frame-remains-failed',fixed,'stale-frame','build-failed'));
 assert.equal(commandFailurePhase({capacityReason:'admission-busy',packageCommandStarted:true,packageCommandClosed:false,nativeClosureUnconfirmed:true},'build','building'),'attention');
 assert.equal(commandFailurePhase({capacityReason:'admission-busy',packageCommandStarted:true,packageCommandClosed:false},'build','building'),'build-failed');
 assert.equal(commandFailurePhase({capacityReason:'admission-busy',packageCommandStarted:false},'build','building'),'waiting');
 assert.equal(commandFailurePhase({capacityReason:'admission-busy'},'build','building'),'build-failed');
 assert.equal(commandFailurePhase({packageCommandStarted:true,packageCommandClosed:true},'canary','deploying'),'attention');
 console.log(JSON.stringify({fixture:'actual-pnpm-prebuild-capacity',nodeVersion:process.version,pnpmVersion:execFileSync('pnpm',['--version'],{encoding:'utf8'}).trim(),results,nativeClosureAndStaleFrameGuardsRetained:true,liveLeaseOrInstallUsed:false}));
 }finally{fs.rmSync(fixture,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
