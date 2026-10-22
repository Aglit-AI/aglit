#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.dev');
if(process.platform!=='darwin')throw Error('This development entry currently exercises the native Mac VM controller');
let resources=path.join(output,'resources'),fresh=true,launch=true,existingVmCpus,profileId,accountsOnly=false;
const args=process.argv.slice(2);
for(let i=0;i<args.length;i++){if(args[i]==='--build-only'){launch=false;continue;}if(args[i]==='--fresh'){fresh=true;continue;}if(args[i]==='--managed'){fresh=false;continue;}if(args[i]==='--accounts-only'){accountsOnly=true;continue;}if(args[i]==='--profile-id'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(args[i+1]??'')){profileId=args[++i];continue;}if(args[i]==='--existing-vm-cpus'&&/^[1-9][0-9]?$/.test(args[i+1]??'')){existingVmCpus=args[++i];continue;}if(args[i]==='--resources'&&path.isAbsolute(args[i+1]??'')){resources=args[++i];continue;}throw Error('Usage: dev [--managed] [--build-only] [--accounts-only] [--profile-id uuid] [--existing-vm-cpus count] [--resources absolute-helper-directory]');}
if(existingVmCpus&&!fresh)throw Error('CPU editing applies only to the isolated development VM');
fs.mkdirSync(output,{recursive:true,mode:0o700});
const tooling=path.join(output,'tooling/node_modules');
const resolve=name=>require.resolve(name,{paths:[root,tooling]});
(async()=>{
 const esbuild=require(resolve('esbuild'));
 const alias={'@aglit-ai/types':path.resolve(root,'../types/src/provider-types.ts'),'@aglit-ai/host-setup-shared/oauth-proxy-release':path.resolve(root,'../host-setup-shared/src/contracts/oauth-proxy-release.cjs')};
 await esbuild.build({entryPoints:[path.join(root,'dev/main.ts')],outfile:path.join(output,'main.cjs'),bundle:true,platform:'node',format:'cjs',loader:{'.py':'text'},target:'node22',external:['electron'],alias,sourcemap:true,nodePaths:[tooling]});
 const browser=await esbuild.build({entryPoints:[path.join(root,'src/setup-renderer.tsx')],outfile:path.join(output,'setup.js'),bundle:true,platform:'browser',format:'iife',target:'es2022',jsx:'automatic',alias,nodePaths:[tooling],metafile:true,sourcemap:true});
 const tailwind=require(resolve('tailwindcss')),postcss=require(resolve('postcss'));
 const content=Object.keys(browser.metafile.inputs).filter(file=>!file.includes('node_modules/')).map(file=>({raw:fs.readFileSync(file,'utf8'),extension:'tsx'}));
 const css=await postcss([tailwind({content,theme:{extend:{}},plugins:[]})]).process(fs.readFileSync(path.join(root,'src/setup.css'),'utf8'),{from:path.join(root,'src/setup.css')});
 fs.writeFileSync(path.join(output,'setup.css'),css.css);
 await esbuild.build({entryPoints:[path.join(root,'src/preload.ts')],outfile:path.join(output,'setup-preload.cjs'),bundle:true,platform:'node',format:'cjs',external:['electron']});
 if(!launch)return;
 const electron=require(resolve('electron'));
 const env={...process.env,NODE_ENV:'development'};delete env.ELECTRON_RUN_AS_NODE;
 const child=spawn(electron,[path.join(output,'main.cjs'),'--resources',resources,...(fresh?[]:['--managed']),...(accountsOnly?['--accounts-only']:[]),...(profileId?['--profile-id',profileId]:[]),...(existingVmCpus?['--existing-vm-cpus',existingVmCpus]:[])],{stdio:'inherit',env});
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>child.kill(signal));
 child.once('exit',code=>{process.exitCode=code??1;});
})().catch(error=>{console.error(error.message);process.exitCode=1;});
