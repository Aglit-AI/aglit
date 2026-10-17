'use strict';
// aglit-ios-publication-v1: verify the exact build and provider publication mode.
function publicationType(authorization, requested=false, pipeline=false){
 if(typeof requested!=='boolean'||typeof pipeline!=='boolean')throw Error('Explicit publication intent required');
 if((pipeline||authorization)&&requested&&authorization?.automaticPublication!==true)throw Error('Automatic publication is not authorized');
 if((pipeline||authorization!==undefined)&&authorization?.authorized!==true)throw Error('Pipeline publication authority required');
 if(authorization?.automaticPublication===true&&(authorization.submitForReview!==true||authorization.compileOnly===true))throw Error('Automatic publication requires review authority');
 return authorization?.automaticPublication===true||requested?'AFTER_APPROVAL':'MANUAL';
}
async function ensurePublication({request,authorize,versionId,buildId,requested=false,pipeline=false}){
 const releaseType=publicationType(await authorize(),requested,pipeline);
 await request(`/appStoreVersions/${versionId}`,{method:'PATCH',body:JSON.stringify({data:{type:'appStoreVersions',id:versionId,attributes:{releaseType}}})});
 if(publicationType(await authorize(),requested,pipeline)!==releaseType)throw Error('Publication authority changed');
 const observed=await request(`/appStoreVersions/${versionId}?fields[appStoreVersions]=releaseType,build&include=build`);
 if(observed.data?.attributes?.releaseType!==releaseType||observed.data?.relationships?.build?.data?.id!==buildId)throw Error('Exact App Store build and publication mode were not verified; no review submitted');
 return releaseType;
}
module.exports={publicationType,ensurePublication};
