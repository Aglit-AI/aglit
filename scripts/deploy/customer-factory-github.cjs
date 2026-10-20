'use strict';
// Native publisher only: existing GitHub login, fixed empty-source release repo.
const { spawnSync } = require('node:child_process');
const { FACTORY_REPO, factoryTag, factoryAssetName, publicationPrefix, parsePublication } = require('./customer-mac-factory-publication-contract.cjs');
const API = `https://api.github.com/repos/${FACTORY_REPO}`;
const denied = () => new Error('Qualified GitHub factory publication unavailable; preserve original inputs and draft assets');
async function bounded(response, limit) {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw denied(); }
  const reader=response.body.getReader(), chunks=[];let size=0;
  try { for (;;) { const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>limit)throw denied();chunks.push(Buffer.from(next.value)); }return Buffer.concat(chunks,size); }
  finally { await reader.cancel().catch(()=>undefined);reader.releaseLock(); }
}
async function customerFactoryStorage(archiveSha256) {
  const prefix=publicationPrefix(archiveSha256),tag=factoryTag(archiveSha256);
  const auth=spawnSync('gh',['auth','token'],{encoding:'utf8',stdio:'pipe',timeout:10000,maxBuffer:65536});
  if(auth.error||auth.status!==0||typeof auth.stdout!=='string')throw denied();
  const token=auth.stdout.trim();if(!token||token.length>4096||/[\s\0]/.test(token))throw denied();
  const headers={Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'aglit-qualified-factory-publisher'};
  const request=(method,route,body)=>fetch(API+route,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  const json=async response=>JSON.parse((await bounded(response,2*1024**2)).toString('utf8'));
  const repository=await json(await request('GET',''));
  if(repository.id!==1426330533||repository.full_name!==FACTORY_REPO||repository.private!==false||repository.default_branch!=='main')throw denied();
  const commit=await json(await request('GET','/commits/main'));
  // Creating a release may create a tag, but never add source or private history.
  if(!/^[a-f0-9]{40}$/.test(commit.sha)||commit.commit?.tree?.sha!=='4b825dc642cb6eb9a060e54bf8d69288fbee4904')throw denied();
  let response=await request('GET','/releases/tags/'+tag),release;
  if(response.status===404){await response.body?.cancel();release=await json(await request('POST','/releases',{tag_name:tag,target_commitish:commit.sha,name:'Qualified Mac factory '+archiveSha256,body:'Qualified factory archive parts. No source code or account configuration.',draft:true,prerelease:true,generate_release_notes:false}));}
  else release=await json(response);
  if(!Number.isSafeInteger(release.id)||release.id<1||release.tag_name!==tag||typeof release.draft!=='boolean'||release.prerelease!==true)throw denied();
  const id=release.id,assets=new Map();let complete=false;
  const verifyTag=async()=>{
    const result=await request('GET','/git/ref/tags/'+tag);
    if(result.status===404&&release.draft){await result.body?.cancel();return;}
    const ref=await json(result);if(ref.ref!=='refs/tags/'+tag||ref.object?.type!=='commit'||ref.object.sha!==commit.sha)throw denied();
  };
  await verifyTag();
  const nameLimit=name=>name==='factory-manifest.json'?262144:/^factory-\d{6}\.part$/.test(name)&&Number(name.slice(8,14))<512?134217728:0;
  const admitAsset=asset=>{
    const maximum=typeof asset?.name==='string'?nameLimit(asset.name):0;
    if(!maximum||!Number.isSafeInteger(asset.id)||asset.id<1||!Number.isSafeInteger(asset.size)||asset.size<1||asset.size>maximum||asset.state!=='uploaded'||assets.has(asset.name))throw denied();
    assets.set(asset.name,{id:asset.id,size:asset.size});
  };
  for(let page=1;page<=11;page++){
    const rows=await json(await request('GET',`/releases/${id}/assets?per_page=100&page=${page}`));
    if(!Array.isArray(rows)||rows.length>100)throw denied();for(const row of rows)admitAsset(row);
    if(rows.length<100){complete=true;break;}
  }
  if(!complete||assets.size>513)throw denied();
  const keyInfo=key=>{
    if(typeof key!=='string'||!key.startsWith(prefix+'/'))throw denied();
    const leaf=key.slice(prefix.length+1),match=/^parts\/(\d{6})$/.exec(leaf);
    if(leaf==='manifest.json')return {name:factoryAssetName(archiveSha256),limit:262144};
    if(!match||Number(match[1])>=512)throw denied();
    return {name:factoryAssetName(archiveSha256,Number(match[1])),limit:134217728};
  };
  const get=async key=>{
    const {name,limit}=keyInfo(key),asset=assets.get(name);if(!asset)return null;
    let result=await fetch(API+'/releases/assets/'+asset.id,{headers:{...headers,Accept:'application/octet-stream'},redirect:'manual',signal:AbortSignal.timeout(120000)});
    if([301,302,303,307,308].includes(result.status)){
      const location=result.headers.get('Location');await result.body?.cancel();if(!location)throw denied();const url=new URL(location);
      if(url.protocol!=='https:'||url.username||url.password||url.port||!['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname))throw denied();
      // The GitHub token never leaves api.github.com / uploads.github.com.
      result=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(120000)});
    }
    const bytes=await bounded(result,limit);if(bytes.length!==asset.size)throw denied();return bytes;
  };
  return Object.freeze({
    get,
    async create(key,body,contentType){
      const {name,limit}=keyInfo(key);
      if(!Buffer.isBuffer(body)||!body.length||body.length>limit||contentType!==(name==='factory-manifest.json'?'application/json':'application/octet-stream'))throw denied();
      if(assets.has(name))return false;if(!release.draft)throw denied();
      const upload=await fetch(`https://uploads.github.com/repos/${FACTORY_REPO}/releases/${id}/assets?name=${name}`,{method:'POST',headers:{...headers,'Content-Type':contentType,'Content-Length':String(body.length)},body,redirect:'error',signal:AbortSignal.timeout(120000)});
      const asset=await json(upload);admitAsset(asset);if(asset.name!==name||asset.size!==body.length)throw denied();return true;
    },
    async commit(){
      const bytes=await get(prefix+'/manifest.json');if(!bytes)throw denied();
      const manifest=parsePublication(JSON.parse(bytes.toString('utf8')),archiveSha256);
      if(assets.size!==manifest.parts.length+1||manifest.parts.some((part,index)=>assets.get(factoryAssetName(archiveSha256,index))?.size!==part.bytes))throw denied();
      if(release.draft){const published=await json(await request('PATCH','/releases/'+id,{draft:false,prerelease:true,target_commitish:commit.sha}));if(published.id!==id||published.tag_name!==tag||published.draft!==false||published.prerelease!==true)throw denied();release=published;}
      await verifyTag();
    },
  });
}
module.exports={customerFactoryStorage};
