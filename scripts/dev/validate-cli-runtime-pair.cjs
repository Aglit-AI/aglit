'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '../..'), file = path.join(root, 'packages/cli/src/updates.cjs');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-pair-'));
const source = 'a'.repeat(40), integrity = 'sha512-' + 'A'.repeat(86) + '==';
const platform = process.platform + '-' + process.arch;
const cli = {name:'@aglit-ai/cli',version:'1.0.99',bin:{aglit:'bin/aglit.cjs'},aglitDesktopRuntimeVersions:{[platform]:'5.0.99-runtime.'+platform}};
const runtime = {name:'@aglit-ai/cli',version:'5.0.99-runtime.'+platform};
let requests=[];
const mod={exports:{}};
const requireOwn=createRequire(file);
vm.runInNewContext(fs.readFileSync(file,'utf8'), {module:mod,exports:mod.exports,__dirname:path.dirname(file),Buffer,process,URL,AbortSignal,console,setTimeout,clearTimeout,require:id=>id==='./installation.cjs'?{root:temp,canonical:()=>{},readInstallation:()=>({version:'5.0.1'})}:requireOwn(id),fetch:async url=>{const selector=decodeURIComponent(new URL(url).pathname.split('/').pop());requests.push(selector);const value=selector==='latest'?cli:selector===runtime.version?runtime:null;assert.ok(value,'must not read independently moving runtime channel');return new Response(JSON.stringify({...value,_npmUser:{name:'aglit-ai-dev',email:'developers@aglit.ai'},dist:{integrity,tarball:'https://registry.npmjs.org/aglit.tgz'}}));}});
(async()=>{try{
 const result=await mod.exports.update({check:true});assert.equal(result.availableRuntimeVersion,'5.0.99');assert.equal(result.updateAvailable,true);assert.deepEqual(requests,['latest',runtime.version]);
 delete cli.aglitDesktopRuntimeVersions;await assert.rejects(mod.exports.update({check:true}),/missing its compatible Desktop runtime/);assert.equal(fs.readdirSync(temp).length,0,'check must preserve installation');
 const readiness=require('../deploy/npm-runtime-readiness.cjs'),original=readiness.assertLatestReady;
 try{const publisher=require('../deploy/npm-package-release.cjs');const output=path.join(temp,'package.json');let matching=false;readiness.assertLatestReady=async platforms=>{assert.deepEqual(platforms,['mac','win']);return ['mac','win'].map(platform=>({platform,sourceCommit:matching?source:'b'.repeat(40),runtimeVersion:'5.0.99-runtime.'+(platform==='mac'?'darwin-arm64':'win32-x64')}));};
 const manifest={os:['darwin','win32']};await assert.rejects(publisher.pairRuntime(manifest,source,output),/SOURCE_MISMATCH/);assert.equal(fs.existsSync(output),false);matching=true;await publisher.pairRuntime(manifest,source,output);assert.equal(Object.keys(JSON.parse(fs.readFileSync(output)).aglitDesktopRuntimeVersions).length,2);
 }finally{readiness.assertLatestReady=original;}
 await assert.rejects(require('../../packages/cli/src/application-updates.cjs').applyApplication('/nonexistent'),/Standalone application archives are retired/);
 const ts=require('typescript'),service={exports:{}};
 const serviceFile=path.join(root,'packages/desktop-app/api/src/services/core/auto-updater-service.ts');
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(serviceFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{module:service,exports:service.exports,process,Buffer,console,require:id=>id.startsWith('.')?{}:id==='electron'?{}:require(id)});
 const legacy=new service.exports.AutoUpdaterService();await assert.rejects(legacy.checkForUpdates(),/aglit update/);await assert.rejects(legacy.downloadUpdate(),/aglit update/);await legacy.checkForUpdatesOnStartup();assert.equal(legacy.autoUpdaterEnabled,false);
 console.log('PASS actual updater resolves immutable paired runtime, refuses incomplete CLI without mutation; publisher rejects old-source runtimes and pins both supported platforms');
}finally{fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
