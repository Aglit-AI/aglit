'use strict';
// Coordinator-only eligibility reads. Waiting never edits a retained workflow,
// allocates a build occurrence, consumes an intent, or changes a store release.
const path=require('node:path');
const {createAppleReadClient}=require('../../../scripts/deploy/pipeline-mobile-stores.cjs');
const {readReleaseWindow}=require('../../../scripts/deploy/ios-release-window.cjs');
const storage=require('./package-cd-storage.cjs');
const {readMobileCandidate}=require('./package-cd-mobile-candidate.cjs');
function createMobileCadence(){
 const waits=new Map();
 async function observe(config,target,state,{production=false}={}){
  if(target.package!=='packages/mobile-app'||target.buildScript!=='build:ios')return {eligible:true,selected:false};
  try{
   const original=storage.configuration(target.directory,config.stateDirectory),repo=original.operatorConfigRoot??original.repo;
   if(typeof repo!=='string'||!path.isAbsolute(repo))throw Error('Original store operator configuration unavailable');
   let selected;
   if(production){
    const candidate=await readMobileCandidate(target,state.sha,state);
    if(!candidate)throw Error('Exact uploaded iOS candidate unavailable');
    selected={version:candidate.version,build:candidate.build};
   }
   const result=await readReleaseWindow(createAppleReadClient(repo),selected);
   if(result.eligible){
    if(result.selected){
     const current=await readMobileCandidate(target,state.sha,state);
     if(!current||current.version!==selected.version||current.build!==selected.build)throw Error('Selected iOS candidate changed during observation');
    }
    waits.delete(target.id);return {...result,...(result.selected?{candidate:{sourceCommit:state.sha,...selected},checkedAt:new Date().toISOString()}:{})};
   }
   waits.set(target.id,{stage:production?'production':'build',reason:result.reason});
  }catch{waits.set(target.id,{stage:production?'production':'build',reason:'app-store-unavailable'});}
  return {eligible:false};
 }
 return {observe,eligible:async(...args)=>(await observe(...args)).eligible,waiting:targetId=>waits.get(targetId),clear:targetId=>waits.delete(targetId)};
}
module.exports={createMobileCadence};
