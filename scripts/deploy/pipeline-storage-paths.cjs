'use strict';
const path=require('node:path'),os=require('node:os');
const buildRoot=(home=os.homedir())=>path.join(home,'.aglit-ai','pipelines');
const releaseArtifacts=(home=os.homedir())=>path.join(buildRoot(home),'release-artifacts');
const packageStore=(home=os.homedir())=>path.join(buildRoot(home),'cache','pnpm','store');
const packageMetadata=(home=os.homedir())=>path.join(buildRoot(home),'cache','pnpm','metadata');
const nativeStoreEvidence=(home=os.homedir())=>path.join(buildRoot(home),'native-pnpm-store');
function publicationWorkspace(packageName,platform,id,home=os.homedir()){
 if(!['desktop-app','host-app'].includes(packageName)||!['mac','win'].includes(platform)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))throw Error('Exact package staging identity required');
 return path.join(buildRoot(home),'staging',packageName+'-'+platform,id);
}
module.exports={buildRoot,releaseArtifacts,packageStore,packageMetadata,nativeStoreEvidence,publicationWorkspace};
