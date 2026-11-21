'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const {createHash} = require('node:crypto');

// Expose only normal sign-in and profile reads on an owner-only socket while
// public ingress is drained. The operator connects over the original SSH route
// and verifies the same Staging TLS certificate used by the public gateway.
async function verifyCutoverAccount({socket, gateway, sourceSha, artifactSha256, accountSha256, assertBound, timeoutMs=120000}) {
  const hostname = 'staging.aglit.ai';
  if (!/^[a-f0-9]{64}$/.test(accountSha256)) throw Error('Original Staging account proof required');
  const dir = path.dirname(socket);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || fs.realpathSync(dir)!==dir || stat.uid!==process.getuid() || stat.mode & 0o077)
    throw Error('Original private acceptance directory required');
  try {fs.lstatSync(socket); throw Error('Staging acceptance socket already exists');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const origin = 'https://'+hostname;
  let callbackVerified=false, accepted;
  const verified=new Promise(resolve=>{accepted=resolve;});
  const routes=new Set(['/auth/providers/tailscale/start','/auth/providers/tailscale/callback','/api/users/me','/__aglit_staging_revision']);
  function privateBytes(file) {
    const s=fs.lstatSync(file);
    if (!s.isFile() || fs.realpathSync(file)!==file || s.nlink!==1 || s.uid!==process.getuid() || s.mode & 0o077)
      throw Error('Original private Staging TLS file required');
    return fs.readFileSync(file);
  }
  const connections=new Set();
  const server=https.createServer({cert:privateBytes(gateway.stagingCertFile),key:privateBytes(gateway.stagingKeyFile),minVersion:'TLSv1.2'},(req,res)=>{
    const deny=()=>res.writeHead(403).end();
    let url;
    try {assertBound();url=new URL(req.url,origin);} catch {return deny();}
    if(req.method!=='GET'||req.headers.host!==hostname||url.origin!==origin||!routes.has(url.pathname))return deny();
    const upstream=http.get({hostname:'127.0.0.1',port:gateway.stagingPort,path:url.pathname+url.search,headers:{
      host:hostname,'x-forwarded-host':hostname,'x-forwarded-proto':'https',...(req.headers.cookie?{cookie:req.headers.cookie}:{})
    },timeout:10000},reply=>{
      const chunks=[];let size=0;
      reply.on('data',chunk=>{size+=chunk.length;if(size>131072)reply.destroy();else chunks.push(chunk);});
      reply.once('error',()=>res.destroy());
      reply.once('aborted',()=>res.destroy());
      reply.once('end',()=>{
        try{
          assertBound();
          const body=Buffer.concat(chunks);
          const headers={'cache-control':'no-store'};
          for(const name of ['location','set-cookie','content-type'])if(reply.headers[name])headers[name]=reply.headers[name];
          if(url.pathname==='/auth/providers/tailscale/callback'&&url.searchParams.has('code')&&
            [302,303].includes(reply.statusCode)&&reply.headers['set-cookie']?.length)callbackVerified=true;
          let match=false;
          if(callbackVerified&&url.pathname==='/api/users/me'&&reply.statusCode===200){
            const id=JSON.parse(body).user?.id;
            match=typeof id==='string' && createHash('sha256').update(id).digest('hex')===accountSha256;
          }
          res.writeHead(reply.statusCode,headers);
          res.end(body,()=>{if(match)accepted();});
        }catch{res.destroy();}
      });
    });
    upstream.once('timeout',()=>upstream.destroy());
    upstream.once('error',()=>res.destroy());
    res.once('close',()=>upstream.destroy());
  });
  server.on('connection',conn=>{connections.add(conn);conn.once('close',()=>connections.delete(conn));});
  let timer;
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(socket,resolve));
    fs.chmodSync(socket,0o600);
    await Promise.race([verified,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Staging candidate account acceptance timed out')),timeoutMs);})]);
    assertBound();
    const revision=await fetch('http://127.0.0.1:'+gateway.stagingPort+'/__aglit_staging_revision',{signal:AbortSignal.timeout(3000)});
    const v=await revision.json();
    if(!revision.ok||v.sourceSha!==sourceSha||v.artifactSha256!==artifactSha256)throw Error('Staging account acceptance revision changed');
  }finally{clearTimeout(timer);for(const conn of connections)conn.destroy();if(server.listening)await new Promise(resolve=>server.close(resolve));}
}
module.exports={verifyCutoverAccount};
