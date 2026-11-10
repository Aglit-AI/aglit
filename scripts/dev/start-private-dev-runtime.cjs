#!/usr/bin/env node
'use strict';
// The existing launchd service owns the watcher as well as the original profile.
// A second independent launcher races KeepAlive and can split API/socket owners.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'../..');
const profileRoot=path.join(os.homedir(),'.aglit-ai/pipeline/pdev/Aglit Computer Use');
const pipeline=path.join(os.homedir(),'.aglit-ai/pipelines/mobile-dev-cache-20261101');
const persistentEnvironment=path.join(profileRoot,'runtime-environment.json');
const environmentFile=fs.existsSync(persistentEnvironment)
 ? persistentEnvironment : path.join(pipeline,'security-replay-env.json');
const stat=fs.lstatSync(environmentFile);
if(!stat.isFile()||stat.uid!==process.getuid()||stat.mode&0o077||stat.nlink!==1)
 throw Error('Private Dev runtime environment file required');
const environment=JSON.parse(fs.readFileSync(environmentFile,'utf8'));
environment.AGLIT_SKIP_LOCAL_WINDOW='1';
if(process.env.AGLIT_PRIVATE_DEV_DOMAIN_ROOT){
 const origins=require('./private-dev-origins.cjs').privateDevOrigins();
 Object.assign(environment,{PUBLIC_API_URL:origins.appOrigin,AGLIT_REMOTE_DOMAIN:origins.domainRoot,AGLIT_REMOTE_APP_HOST:origins.appHost});
}
// launchd has a minimal PATH. Retain the selected Node shim's directory too:
// its package manager can live beside the shim rather than the resolved binary.
const invokedNodeDirectory=path.isAbsolute(process.argv0)?path.dirname(process.argv0):'';
environment.PATH=[invokedNodeDirectory,path.dirname(fs.realpathSync(process.execPath)),path.join(root,'node_modules','.bin'),environment.PATH||process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin'].filter(Boolean).join(path.delimiter);
Object.assign(process.env,environment);
process.argv=[process.execPath,path.join(__dirname,'watch-computer-use.cjs'),'--root',profileRoot];
if(process.env.AGLIT_DEV_RELOAD_NATIVE !== '0') process.argv.push('--reload-native');
require('./watch-computer-use.cjs');
