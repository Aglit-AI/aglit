'use strict';
// Store review observations are read-only and never authorize a release.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveGooglePlayAccount}=require('../dev/google-service-account.cjs');
const {operatorConfigurationRoots,readOperatorFile}=require('./pipeline-operator-config.cjs');
function operatorBytes(file){return readOperatorFile(file,{bound:process.env.AGLIT_PIPELINE_SOURCE_COMMIT!==undefined,optional:false,maximumBytes:1048576});}
const urls={
 'app-store':'https://appstoreconnect.apple.com/apps/6754395814/distribution/reviewsubmissions',
 'google-play':'https://play.google.com/console',
};
const appleStates={PREPARE_FOR_SUBMISSION:'draft',READY_FOR_REVIEW:'draft',DEVELOPER_REJECTED:'draft',WAITING_FOR_REVIEW:'waiting-for-review',IN_REVIEW:'in-review',REJECTED:'rejected',METADATA_REJECTED:'rejected',INVALID_BINARY:'rejected',ACCEPTED:'approved',PENDING_DEVELOPER_RELEASE:'approved',PENDING_APPLE_RELEASE:'approved',PROCESSING_FOR_DISTRIBUTION:'approved',READY_FOR_SALE:'published',READY_FOR_DISTRIBUTION:'published'};
const playStates={RELEASE_LIFECYCLE_STATE_DRAFT:'draft',RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW:'draft',RELEASE_LIFECYCLE_STATE_IN_REVIEW:'in-review',RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED:'approved',RELEASE_LIFECYCLE_STATE_NOT_APPROVED:'rejected',RELEASE_LIFECYCLE_STATE_PUBLISHED:'published'};
function credentials(repo){
 if(process.env.AGLIT_PIPELINE_SOURCE_COMMIT!==undefined&&operatorConfigurationRoots({sourceRoot:repo,packagePath:'packages/mobile-app'}).operatorRoot!==require('node:fs').realpathSync(repo))throw Error('Store operator root differs from trusted pipeline binding');
 const env={};
 const allowed=/^(ASC_(?:APP_ID|ISSUER_ID|KEY_ID|KEY_PATH)|APP_STORE_CONNECT_(?:ISSUER_ID|KEY_ID|KEY_PATH|PRIVATE_KEY_PATH)|GOOGLE_PLAY_(?:SERVICE_ACCOUNT_KEY_PATH|SERVICE_ACCOUNT_KEY_JSON|ACCESS_TOKEN)|GOOGLE_PLAY_KEY_SECRET_NAME|GCP_PROJECT_ID)$/;
 for(const rel of ['.env.shared','.env.production','.env.local','packages/mobile-app/.env.local']){
  const file=path.join(repo,rel);if(!fs.existsSync(file))continue;
  for(const line of operatorBytes(file).toString('utf8').split('\n')){
   const match=/^([^=:#]+)=(.*)$/.exec(line);
   if(match&&allowed.test(match[1].trim()))env[match[1].trim()]=match[2].trim();
  }
 }
 for(const [key,value] of Object.entries(process.env))if(allowed.test(key)&&value)env[key]=value;
 env.ASC_ISSUER_ID=env.APP_STORE_CONNECT_ISSUER_ID||env.ASC_ISSUER_ID;
 env.ASC_KEY_ID=env.APP_STORE_CONNECT_KEY_ID||env.ASC_KEY_ID;
 env.ASC_KEY_PATH=env.APP_STORE_CONNECT_KEY_PATH||env.APP_STORE_CONNECT_PRIVATE_KEY_PATH||env.ASC_KEY_PATH;
 return env;
}
function jwt(header,payload,key,algorithm){
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const value=encode(header)+'.'+encode(payload);
 return value+'.'+crypto.sign(algorithm,Buffer.from(value),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
}
// Shared Apple authentication/transport for native store uploads and observers.
// The caller supplies the original key-file bytes; tokens never enter argv/logs.
function createAppleApiClient({issuerId,keyId,privateKey}){
 if(typeof issuerId!=='string'||! /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(issuerId)||typeof keyId!=='string'||! /^[A-Z0-9]{10}$/.test(keyId))throw Error('Existing Apple API-key identity required');
 return async route=>{
  const url=new URL(route,'https://api.appstoreconnect.apple.com/v1/');
  if(url.origin!=='https://api.appstoreconnect.apple.com'||!url.pathname.startsWith('/v1/')||url.username||url.password||url.hash)throw Error('Fixed Apple API origin required');
  const now=Math.floor(Date.now()/1000),token=jwt({alg:'ES256',kid:keyId,typ:'JWT'},{iss:issuerId,iat:now,exp:now+300,aud:'appstoreconnect-v1'},privateKey,'sha256');
  return json(url.href,token,{method:'GET',redirect:'error',cache:'no-store'});
 };
}
function appleCredential(repo,env){
 if(env.ASC_APP_ID&&env.ASC_APP_ID!=='6754395814')throw Error('Unexpected App Store identity');
 if(!env.ASC_ISSUER_ID&&!env.ASC_KEY_ID&&!env.ASC_KEY_PATH){
  const stored=require('./app-store-connect-credential.cjs').storedAppStoreCredential('6754395814');
  if(stored)return stored;
 }
 if(!env.ASC_ISSUER_ID||!env.ASC_KEY_ID||!env.ASC_KEY_PATH)throw Error('Existing App Store credential unavailable');
 const privateKey=operatorBytes(path.isAbsolute(env.ASC_KEY_PATH)?env.ASC_KEY_PATH:path.resolve(repo,'packages/mobile-app',env.ASC_KEY_PATH));
 return {issuerId:env.ASC_ISSUER_ID,keyId:env.ASC_KEY_ID,privateKey};
}
function createAppleReadClient(repo){
 return require('./ios-release-window.cjs').createReadOnlyClient({appId:'6754395814',...appleCredential(repo,credentials(repo))});
}
async function json(url,token,options={}){
 const response=await fetch(url,{...options,headers:{...(token?{Authorization:'Bearer '+token}:{}),...options.headers},signal:AbortSignal.timeout(12000)});
 const text=await response.text();if(text.length>1024*1024)throw Error('Store response exceeds bound');
 let value;try{value=JSON.parse(text);}catch{if(response.ok)throw Error('Store response is invalid');}
 if(!response.ok){
  // Retain only bounded provider status/reason codes. Error messages and bodies
  // can contain account data; neither belongs in pipeline diagnostics.
  const code=input=>typeof input==='string'&&/^[A-Za-z0-9_.-]{1,96}$/.test(input)?input:null;
  const reasons=[...(Array.isArray(value?.error?.errors)?value.error.errors.slice(0,8):[]),
   ...(Array.isArray(value?.error?.details)?value.error.details.slice(0,8):[])].map(item=>code(item?.reason)).filter(Boolean);
  throw Object.assign(Error('Store observation unavailable'),{httpStatus:response.status,
   providerStatus:code(value?.error?.status),providerReasons:[...new Set(reasons)]});
 }
 return value;
}
const empty=store=>({store,checkedAt:Date.now(),state:'unknown',version:null,build:null,rawState:null,reason:null,reasonSource:'unavailable',consoleUrl:urls[store]});
async function apple(repo,env){
 const {issuerId,keyId,privateKey}=appleCredential(repo,env);
 const now=Math.floor(Date.now()/1000),token=jwt({alg:'ES256',kid:keyId,typ:'JWT'},{iss:issuerId,iat:now,exp:now+300,aud:'appstoreconnect-v1'},privateKey,'sha256');
 const base='https://api.appstoreconnect.apple.com/v1';
 const response=await json(base+'/apps/6754395814/appStoreVersions?filter[platform]=IOS&limit=20',token);
 if(!Array.isArray(response.data)||!response.data.length||response.data.length>20)throw Error('Missing App Store version');
 const versions=response.data.filter(v=>v.attributes?.platform==='IOS').sort((a,b)=>Date.parse(b.attributes.createdDate)-Date.parse(a.attributes.createdDate));
 const version=versions[0];if(!version||!/^[-a-zA-Z0-9]+$/.test(version.id))throw Error('Invalid App Store version identity');
 const build=(await json(base+'/appStoreVersions/'+version.id+'/build',token)).data;
 // appStoreState is deprecated. Retain a fallback for an older ASC response.
 const attrs=version.attributes,rawState=attrs.appVersionState??attrs.appStoreState;
 return {...empty('app-store'),state:appleStates[rawState]||'unknown',version:typeof attrs.versionString==='string'?attrs.versionString.slice(0,64):null,build:typeof build?.attributes?.version==='string'?build.attributes.version.slice(0,32):null,rawState:typeof rawState==='string'?rawState.slice(0,96):null};
}
async function playToken(repo,env){
 if(env.GOOGLE_PLAY_ACCESS_TOKEN)return env.GOOGLE_PLAY_ACCESS_TOKEN;
 const account=resolveGooglePlayAccount({env,root:path.join(repo,'packages/mobile-app'),readFile:operatorBytes});
 const now=Math.floor(Date.now()/1000),assertion=jwt({alg:'RS256',typ:'JWT'},{iss:account.client_email,scope:'https://www.googleapis.com/auth/androidpublisher',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+300},account.private_key,'RSA-SHA256');
 const result=await json('https://oauth2.googleapis.com/token',null,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 if(typeof result.access_token!=='string'||!result.access_token)throw Error('Google credential unavailable');
 return result.access_token;
}
async function google(repo,env){
 const token=await playToken(repo,env);if(!token)throw Error('Existing Play credential unavailable');
 const result=await json('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/ai.aglit.mobile/tracks/production/releases',token);
 if(!Array.isArray(result.releases)||!result.releases.length||result.releases.length>20)throw Error('Missing Play release');
 const build=r=>Math.max(0,...(Array.isArray(r.activeArtifacts)?r.activeArtifacts:[]).map(a=>Number.isSafeInteger(a.versionCode)&&a.versionCode>0?a.versionCode:0));
 const release=[...result.releases].sort((a,b)=>build(b)-build(a))[0],code=build(release);
 if(!code)throw Error('Missing Play version code');
 return {...empty('google-play'),state:playStates[release.releaseLifecycleState]||'unknown',version:typeof release.releaseName==='string'&&release.releaseName?release.releaseName.slice(0,64):null,build:String(code),rawState:typeof release.releaseLifecycleState==='string'?release.releaseLifecycleState.slice(0,96):null};
}
/** Read exactly one store without converting an unavailable observation into an
 * empty inventory. Errors retain bounded HTTP/provider status and reason codes;
 * provider messages, response bodies and credentials are never exposed. */
async function observeStore(config,store){
 if(!Object.hasOwn(urls,store))throw Error('Known mobile store required');
 const repo=config?.operatorConfigRoot??config?.repo;
 if(typeof repo!=='string'||!path.isAbsolute(repo))throw Error('Absolute configured store operator root required');
 const env=credentials(repo);
 return store==='app-store'?apple(repo,env):google(repo,env);
}
async function observe(config){
 // Release tooling runs from a credential-free frozen source checkout.
 // Store credentials stay in the existing configured operator directory.
 const repo=config?.operatorConfigRoot??config?.repo;
 if(typeof repo!=='string'||!path.isAbsolute(repo))throw Error('Absolute configured store operator root required');
 const results=await Promise.allSettled(['app-store','google-play'].map(store=>observeStore(config,store)));
 return results.map((result,index)=>result.status==='fulfilled'?result.value:empty(index?'google-play':'app-store'));
}
/** Package-owned verification reads one exact artifact, never a latest-version
 * substitute. Unlike inventory observation, unavailable data rejects the command. */
async function observeCandidate(config,candidate){
 if(!candidate||Object.keys(candidate).sort().join(',')!=='build,store,version'||!['app-store','google-play'].includes(candidate.store)||
  typeof candidate.version!=='string'||!/^\d+\.\d+\.\d+$/.test(candidate.version)||typeof candidate.build!=='string'||! /^[1-9][0-9]{0,31}$/.test(candidate.build))throw Error('Exact store candidate required');
 const repo=config?.operatorConfigRoot??config?.repo;
 if(typeof repo!=='string'||!path.isAbsolute(repo))throw Error('Absolute configured store operator root required');
 try{
  if(candidate.store==='app-store'){
   const request=createAppleReadClient(repo);let next='https://api.appstoreconnect.apple.com/v1/apps/6754395814/appStoreVersions?'+new URLSearchParams({'filter[platform]':'IOS','fields[appStoreVersions]':'versionString,appStoreState,appVersionState,platform',limit:'200'}),selected;
   for(let page=0;next;page++){
    if(page>=10)throw Error('Store version page bound reached');
    const value=await request(next);
    if(!Array.isArray(value?.data)||value.data.length>200)throw Error('Store version inventory unavailable');
    for(const version of value.data){
     if(version?.attributes?.platform!=='IOS'||version.attributes.versionString!==candidate.version)continue;
     if(selected||version.type!=='appStoreVersions'||! /^[A-Za-z0-9-]{1,100}$/.test(version.id||''))throw Error('Store candidate is ambiguous');
     selected=version;
    }
    next=value.links?.next??null;if(next!==null&&typeof next!=='string')throw Error('Store version pagination unavailable');
   }
   if(!selected)throw Error('Exact App Store version is not submitted');
   const build=(await request('https://api.appstoreconnect.apple.com/v1/appStoreVersions/'+selected.id+'/build')).data;
   if(build?.type!=='builds'||build.attributes?.version!==candidate.build)throw Error('App Store version has another build');
   const rawState=selected.attributes.appVersionState??selected.attributes.appStoreState;
   return {...empty('app-store'),state:appleStates[rawState]||'unknown',version:candidate.version,build:candidate.build,rawState:typeof rawState==='string'?rawState.slice(0,96):null};
  }
  const token=await playToken(repo,credentials(repo));if(!token)throw Error('Existing Play credential unavailable');
  const result=await json('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/ai.aglit.mobile/tracks/production/releases',token);
  if(!Array.isArray(result.releases)||result.releases.length>20)throw Error('Play release inventory unavailable');
  const matching=result.releases.filter(release=>(release?.track===undefined||release.track==='production')&&Array.isArray(release?.activeArtifacts)&&release.activeArtifacts.length<=2048&&release.activeArtifacts.some(artifact=>Number.isSafeInteger(artifact?.versionCode)&&String(artifact.versionCode)===candidate.build));
  if(matching.length!==1)throw Error('Exact Play production candidate is absent or ambiguous');
  const release=matching[0],rawState=release.releaseLifecycleState;
  return {...empty('google-play'),state:playStates[rawState]||'unknown',version:typeof release.releaseName==='string'?release.releaseName.slice(0,64):null,build:candidate.build,rawState:typeof rawState==='string'?rawState.slice(0,96):null};
 }catch{throw Error('Exact store candidate status is unavailable; preserve the existing release and check the store console');}
}
module.exports={observe,observeStore,createAppleReadClient,observeCandidate,createAppleApiClient};
if(require.main===module){
 const repo=process.argv[2];
 if(!repo||!path.isAbsolute(repo)){console.error('Absolute configured repository required');process.exitCode=1;}
 else observe({repo}).then(value=>console.log(JSON.stringify(value))).catch(()=>{console.error('Store observation unavailable');process.exitCode=1});
}
