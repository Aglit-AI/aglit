#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const root=path.resolve(__dirname,'../..'),load=createRequire(path.join(process.env.AGLIT_POLICY_FIXTURE_DEPS||root,'package.json'));
const {JSDOM}=load('jsdom'),{transformSync}=load('esbuild');
async function main(){
 const dom=new JSDOM('<!doctype html><html><body>'+['pipeline-list','pipeline-detail','pipeline-title','pipeline-back','pipeline-breadcrumb-separator','pipeline-description','cd-badge','message','sync-state','refresh'].map(id=>'<div id="'+id+'"></div>').join('')+'</body></html>',{url:'https://pipelines.aglit.ai/desktop',runScripts:'outside-only'}),w=dom.window;
 const source='a'.repeat(40),queued='b'.repeat(40),date=new Date().toISOString();
 const make=(id,name)=>({definition:{id,name,packageName:'@aglit-ai/desktop-app',steps:[{id:'build',script:'build'},{id:'canary',script:'deploy:canary'}]},runnerId:id==='desktop-mac'?'agle':'eglit',targetId:id,reportKey:id==='desktop-mac'?'package-cd:agle':'package-cd:eglit',status:'paused',available:true,reportedAt:date,intervalSeconds:60,run:{id:'55555555-5555-4555-8555-555555555555',sourceCommit:source,status:'paused',createdAt:date,startedAt:date,completedAt:null},attempts:[],target:{id,packageName:'@aglit-ai/desktop-app',phase:'paused',sourceCommit:source,...(id==='desktop-mac'?{queuedSourceCommit:queued}:{}),stages:['canary'],completedStages:[]},gates:[{targetId:id,stage:'build',available:true,value:{enabled:true,revision:1}},{targetId:id,stage:'canary',available:true,value:{enabled:false,revision:1}}],recoveries:[],builds:[],attemptsTruncated:false});
 w.aglitPipelineRemote={api:async name=>({handled:true,value:name==='pipelines'?{readAt:date,pipelines:[make('desktop-mac','Mac'),make('desktop-win','Windows')]}:{runs:[],items:[],available:true}})};w.pipelineRoutes={};
 w.module={exports:{}};w.exports=w.module.exports;
 const js=transformSync(fs.readFileSync(path.join(root,'packages/pipeline-app/src/browser.ts'),'utf8'),{loader:'ts',format:'cjs',target:'es2022'}).code;w.eval(js);
 const management=()=>({element:(tag,text,classes)=>{const e=w.document.createElement(tag);if(text!==undefined)e.textContent=text;if(classes)e.className=classes;return e;},append:(parent,...children)=>{for(const child of children)if(child)parent.append(child);},actionButton:(text,action)=>{const b=w.document.createElement('button');b.textContent=text;b.onclick=action;return b;}});
 w.module.exports.pipelineBrowser([{name:'Desktop',description:'Desktop release',packageName:'@aglit-ai/desktop-app',path:'/desktop',aliases:[]}],management);
 for(let i=0;i<50&&!w.document.querySelector('.platform-lane');i++)await new Promise(r=>setTimeout(r,10));
 const lanes=[...w.document.querySelectorAll('.platform-lane')];assert.equal(lanes.length,2);
 assert.match(lanes[0].textContent,/Source a{12}/);assert.match(lanes[0].textContent,/Queued b{12}/);assert.ok(!lanes[1].textContent.includes('Queued'));
 assert.ok(!lanes[0].textContent.includes('Running a'));assert.ok(lanes[0].querySelector('button[aria-label="Enable progression into canary"]'));assert.ok(!lanes[0].querySelector('.stage-activity')); 
 const output=process.argv[2];if(output){if(!path.isAbsolute(output))throw Error('Absolute owned proof path required');fs.writeFileSync(output,dom.serialize(),{flag:'wx',mode:0o600});}
 console.log(JSON.stringify({passed:4,actualRenderer:'pipelineBrowser→render→parallel Desktop renderSteps',checks:['admitted/source retained','latest queue visible only on Mac','paused gate remains disabled with no running activity','Windows has no queue']},null,2));w.close();
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
