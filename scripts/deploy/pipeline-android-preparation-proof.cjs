'use strict';
// Frozen pre-upload adapter proof shared by read-only recovery and lane admission.
const fs=require('node:fs'),path=require('node:path');
function closedAndroidLeaseQualified(source){
 try{
  const hash=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
  const adapter=fs.readFileSync(path.join(source,'scripts/deploy/pipeline-resource-release.cjs'),'utf8');
  const start=adapter.indexOf("   run(process.execPath,[script,'--build-only','--no-bump','--skip-git','--skip-clean']);");
  const end=adapter.indexOf('\n  }\n  if(artifacts.length!==1)',start);
  if(start<0||end<start||hash(adapter.slice(start,end))!=='6ef7939b3c09f3a2070142f68326cf1f992c861849ffd490610fcd6a5c63edbb'||hash(fs.readFileSync(path.join(source,'packages/mobile-app/scripts/deploy-android.js')))!=='d14797a22b9ccc64de233210691bc9c2707602215edbd39f70cb679ec1669e2a')return false;
  for(const relative of ['packages/mobile-app/android/app/build/outputs/bundle/release/app-release.aab','packages/mobile-app/android/app/build/outputs/apk/release/app-release.apk']){try{fs.lstatSync(path.join(source,relative));return false;}catch(error){if(error.code!=='ENOENT')throw error;}}
  return true;
 }catch{return false;}
}
module.exports={closedAndroidLeaseQualified};
