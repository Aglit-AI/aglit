'use strict';
// Default: verify the committed Host managed-viewer pins match the authoritative API schemas.
// --write: regenerate them (run by packages/types generate:interfaces after schema edits). When
// the Host YAML parser is not installed (filtered installs), --write skips instead of failing.
const path=require('node:path'),fs=require('node:fs'),{createRequire}=require('node:module'),{spawnSync}=require('node:child_process');
const write=process.argv.includes('--write');
if(write&&(process.env.AGLIT_PIPELINE_SOURCE_COMMIT||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT)){console.log('[managed-viewer-policy] Pipeline source is committed; skipped regeneration');return;}
const own=createRequire(path.join(__dirname,'../package.json'));
let parser;
try{parser=fs.realpathSync(path.dirname(own.resolve('yaml/package.json')));}
catch(error){if(write&&error.code==='MODULE_NOT_FOUND'){console.log('[managed-viewer-policy] Host YAML parser not installed; skipped regeneration');return;}throw error;}
const result=spawnSync(process.execPath,[path.join(__dirname,'../../desktop-app/scripts/generate-managed-viewer-policy.mjs'),...(write?[]:['--check']),'--yaml-module',parser],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status===0?0:1;
