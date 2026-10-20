'use strict';
const {performance}=require('node:perf_hooks');
const {parsePackageCdReport}=require('../src/package-cd-report.cjs');
const storage=require('./package-cd-storage.cjs');
const {observe}=require('../../../scripts/deploy/pipeline-mobile-stores.cjs');
const observers=new WeakMap();

/** Read-only store polling belongs to the Mac status owner. The caller proves
 * the deployed API reader before enabling it. Credentials remain in the existing
 * private original operator configuration; observations never authorize release.
 * A failed poll becomes an explicit empty canonical observation, never an older
 * approval or an operator-authored reason. No local state or artifacts are written. */
async function storeObservations(config,readerReady) {
  if(readerReady!==true||process.platform!=='darwin'||config.report?.key!=='package-cd:agle')return undefined;
  const target=config.targets.find(target=>target.package==='packages/mobile-app'&&(!target.platform||target.platform==='darwin'));
  if(!target)return undefined;
  let current=observers.get(config);
  if(!current){current={lastAttempt:-Infinity,observations:undefined,pending:undefined};observers.set(config,current);}
  if(current.pending)return current.pending;
  if(current.observations!==undefined&&performance.now()-current.lastAttempt<60000)return current.observations;
  current.lastAttempt=performance.now();
  current.pending=(async()=>{
    try {
      // This reads the same original-host configuration as release admission,
      // without entering its build-capacity or command-execution paths.
      const observations=await observe(storage.configuration(target.directory,config.stateDirectory));
      current.observations=parsePackageCdReport(JSON.stringify({reportedAt:new Date().toISOString(),intervalSeconds:config.intervalSeconds,targets:[],mobileStores:observations})).mobileStores;
    }catch{current.observations=[];}
    return current.observations;
  })();
  try{return await current.pending;}
  finally{current.pending=undefined;}
}
module.exports={storeObservations};
