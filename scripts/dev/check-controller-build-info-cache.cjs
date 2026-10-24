#!/usr/bin/env node
'use strict';
// Execute the actual build-info source in independent module instances, as a
// freshly bundled service does after preserving canonical-app replacement.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module'),{pathToFileURL}=require('node:url');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'controller-build-info-cache-'))),canonical=path.join(root,'Aglit AI.app'),previous=path.join(root,'previous.app');
const originalResources=process.resourcesPath,originalExplicit=process.env.AGLIT_DESKTOP_BUILD_INFO_PATH;
const fileFor=app=>path.join(app,'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));};
async function main(){
 delete process.env.AGLIT_DESKTOP_BUILD_INFO_PATH;process.resourcesPath=path.join(canonical,'Contents/Resources');
 const old={gitCommit:'a'.repeat(40),fingerprint:'old-owner-aggregate',supervisorFingerprint:'old-owner-supervisor',files:[]};
 const hybrid={...old,fingerprint:'sealed-hybrid-aggregate',supervisorFingerprint:'sealed-hybrid-supervisor'};
 write(fileFor(canonical),old);
 const source=path.resolve(__dirname,'../../packages/desktop-app/api/src/build-info.ts'),code='const __dirname='+JSON.stringify(root)+';\n'+stripTypeScriptTypes(fs.readFileSync(source,'utf8'),{mode:'strip'}),moduleFile=path.join(root,'exact-build-info.mjs');
 fs.writeFileSync(moduleFile,code);const owner=await import(pathToFileURL(moduleFile).href+'?owner');assert.deepEqual(owner.getDesktopBuildInfo(),old);
 fs.renameSync(canonical,previous);write(fileFor(canonical),hybrid);
 const service=await import(pathToFileURL(moduleFile).href+'?service');
 assert.deepEqual(owner.getDesktopBuildInfo(),old);assert.deepEqual(service.getDesktopBuildInfo(),hybrid);
 // A later disk mutation does not silently rewrite either module's loaded cache.
 write(fileFor(canonical),{...hybrid,fingerprint:'other-unadmitted-disk-bytes'});
 assert.deepEqual(owner.getDesktopBuildInfo(),old);assert.deepEqual(service.getDesktopBuildInfo(),hybrid);
 console.log(JSON.stringify({passed:5,actualSource:source,originalCachePreserved:true,freshServiceReadsSealedHybrid:true,serviceAdoption:false}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{if(originalResources===undefined)delete process.resourcesPath;else process.resourcesPath=originalResources;if(originalExplicit===undefined)delete process.env.AGLIT_DESKTOP_BUILD_INFO_PATH;else process.env.AGLIT_DESKTOP_BUILD_INFO_PATH=originalExplicit;fs.rmSync(root,{recursive:true});});
