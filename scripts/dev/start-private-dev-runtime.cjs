#!/usr/bin/env node
'use strict';
// The existing launchd service owns the watcher as well as the original profile.
// A second independent launcher races KeepAlive and can split API/socket owners.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'../..');
const pipeline=path.join(os.homedir(),'.aglit-ai/pipelines/mobile-dev-cache-20261101');
const environment=JSON.parse(fs.readFileSync(path.join(pipeline,'security-replay-env.json'),'utf8'));
environment.AGLIT_SKIP_LOCAL_WINDOW='1';
environment.PATH=[path.dirname(fs.realpathSync(process.execPath)),path.join(root,'node_modules','.bin'),environment.PATH||process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin'].join(path.delimiter);
Object.assign(process.env,environment);
process.argv=[process.execPath,path.join(__dirname,'watch-computer-use.cjs'),'--root',path.join(os.homedir(),'.aglit-ai/pipeline/pdev/Aglit Computer Use'),'--reload-native'];
require('./watch-computer-use.cjs');
