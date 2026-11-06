'use strict';
const path=require('node:path'),fs=require('node:fs'),{createRequire}=require('node:module'),{spawnSync}=require('node:child_process');
const own=createRequire(path.join(__dirname,'../package.json'));
const parser=fs.realpathSync(path.dirname(own.resolve('yaml/package.json')));
const result=spawnSync(process.execPath,[path.join(__dirname,'generate-managed-viewer-policy.mjs'),'--check','--yaml-module',parser],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status===0?0:1;
