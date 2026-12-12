'use strict';
// Local Worker runtimes use HTTP/1 for fetch; APNs only accepts HTTP/2.
// This adapter changes transport only. Authorization, encryption and JWTs stay
// in the existing push worker. It cannot forward to arbitrary destinations.
const http2=require('node:http2');
const http=require('node:http');
const crypto=require('node:crypto');
function createApnsFetch({sandbox,bundleId,Response=globalThis.Response}) {
 const origin=sandbox?'https://api.sandbox.push.apple.com':'https://api.push.apple.com';
 return async request=>{
  const url=new URL(request.url);
  if(url.origin!==origin||url.search||url.hash||!/^\/3\/device\/[a-f0-9]{64}$/i.test(url.pathname)||request.method!=='POST'||request.headers.get('apns-topic')!==bundleId||!/^bearer [A-Za-z0-9_.-]+$/i.test(request.headers.get('authorization')||''))return new Response('Invalid APNs transport request',{status:400});
  const body=Buffer.from(await request.arrayBuffer());
  if(body.length>4096)return new Response('{"reason":"PayloadTooLarge"}',{status:413,headers:{'content-type':'application/json'}});
  return new Promise(resolve=>{
   let session,stream,done=false;
   const finish=(status,body,headers={})=>{if(done)return;done=true;clearTimeout(timer);stream?.close();session?.destroy();resolve(new Response(body,{status,headers}));};
   const timer=setTimeout(()=>finish(504,'{"reason":"APNs transport timed out"}'),15000);
   try{
    session=http2.connect(origin);
    session.on('error',()=>finish(502,'{"reason":"APNs HTTP2 connection failed"}'));
    const headers={':method':'POST',':path':url.pathname};
    for(const name of ['authorization','apns-topic','apns-push-type','apns-priority','apns-expiration','apns-collapse-id','content-type']){const value=request.headers.get(name);if(value)headers[name]=value;}
    stream=session.request(headers);
    let status=502,responseHeaders={},chunks=[],size=0;
    stream.on('response',headers=>{status=Number(headers[':status']);for(const name of ['apns-id','content-type'])if(typeof headers[name]==='string')responseHeaders[name]=headers[name];});
    stream.on('data',chunk=>{size+=chunk.length;if(size>16384)finish(502,'{"reason":"Invalid APNs response"}');else chunks.push(chunk);});
    stream.on('error',()=>finish(502,'{"reason":"APNs HTTP2 stream failed"}'));
    stream.on('end',()=>finish(status,Buffer.concat(chunks),responseHeaders));
    stream.end(body);
   }catch{finish(502,'{"reason":"APNs HTTP2 connection failed"}');}
  });
 };
}
async function startApnsBridge(options){
 const send=createApnsFetch(options),token=crypto.randomBytes(32).toString('base64url');
 // Distribution-signed Dev builds receive tokens for Apple's distribution
 // gateway. Both transports enforce the same fixed Dev bundle and request shape.
 const distribution=options.allowDevDistribution && options.sandbox && options.bundleId==='ai.aglit.mobile.dev'
   ? createApnsFetch({...options,sandbox:false}) : undefined;
 const server=http.createServer(async(req,res)=>{
  if(req.headers['x-aglit-apns-transport']!==token){res.writeHead(403).end();return;}
  let size=0,chunks=[];
  try{
   for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413).end();return;}chunks.push(chunk);}
   const useDistribution=req.headers['x-aglit-dev-apns-environment']==='production';
   if(useDistribution&&!distribution){res.writeHead(403).end();return;}
   const origin=options.sandbox&&!useDistribution?'https://api.sandbox.push.apple.com':'https://api.push.apple.com';
   const transport=useDistribution?distribution:send;
   const response=await transport(new Request(origin+req.url,{method:req.method,headers:req.headers,body:Buffer.concat(chunks)}));
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(502).end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {url:'http://127.0.0.1:'+server.address().port,token,stop:()=>new Promise(resolve=>server.close(resolve))};
}
module.exports={createApnsFetch,startApnsBridge};
