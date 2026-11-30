'use strict';
// Numeric release telemetry only. No commands, file paths, identities or credentials.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{performance}=require('node:perf_hooks');
const root=path.resolve(__dirname,'../..');
const stages=new Set(['dependencies','desktop-native-vm','compile','package','app-sign','native-provenance-sign','app-notarize','dmg-create','dmg-sign','dmg-notarize','zip-create','windows-sign','privacy','upload']);
function write(value){
 const file=process.env.AGLIT_GITHUB_RELEASE_TIMINGS;if(!file)return;
 const relative=path.relative(root,file).split(path.sep).join('/');
 if(!path.isAbsolute(file)||!/^release\/github-(?:build|stage)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/timings\.jsonl$/.test(relative)&&!require('./package-publication-stage.cjs').assertTimingsFile(file,root)&&!(process.platform==='darwin'&&process.env.AGLIT_PACKAGE_BUILD_RESERVATION!==undefined&&require('./package-output-allocation.cjs').assertTimingsFile(file,root)))throw Error('Owned release timing destination required');
 const parent=path.dirname(file),st=fs.lstatSync(parent);
 if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(parent)!==parent||process.getuid&&(st.uid!==process.getuid()||(st.mode&0o077)))throw Error('Private release timing directory required');
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>1048576)throw Error('Bounded release timings required');fs.writeSync(fd,JSON.stringify(value)+'\n');}finally{fs.closeSync(fd);}
}
function begin(stage){if(!stages.has(stage))throw Error('Unknown release timing stage');const id=randomUUID(),started=performance.now();write({stage,id,phase:'start',at:Date.now()});return success=>write({stage,id,phase:'finish',at:Date.now(),durationMs:Math.round(performance.now()-started),success});}
async function measure(stage,operation){const finish=begin(stage);try{const result=await operation();finish(true);return result;}catch(error){finish(false);throw error;}}
function measureSync(stage,operation){const finish=begin(stage);try{const result=operation();finish(true);return result;}catch(error){finish(false);throw error;}}
function skip(stage){if(!stages.has(stage))throw Error('Unknown release timing stage');write({stage,phase:'skipped',at:Date.now(),reason:'not-required'});}
function summarize(file){const events=fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));const result={};for(const event of events){if(event.phase==='skipped'){if(!stages.has(event.stage)||event.reason!=='not-required')throw Error('Invalid timing skip');result[event.stage]={status:'skipped',attempts:0,totalMs:0,failures:0};continue;}if(event.phase!=='finish')continue;if(!stages.has(event.stage)||!Number.isSafeInteger(event.durationMs)||event.durationMs<0||typeof event.success!=='boolean')throw Error('Invalid release timing event');const row=result[event.stage]??={attempts:0,totalMs:0,failures:0};row.status='measured';row.attempts++;row.totalMs+=event.durationMs;if(!event.success)row.failures++;}return result;}
module.exports={measure,measureSync,summarize,skip};
