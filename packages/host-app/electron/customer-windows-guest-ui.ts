import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { Duplex, type Readable, type Writable } from 'node:stream';
import type { Socket } from 'node:net';
import type {CustomerHostProductConnection} from './customer-host-product-connection';
import {parseCustomerHostPipelineExchangeInput,parseCustomerHostPipelineExchangeResult} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';
import { customerHostPipelineOperation, managedViewerSdkSecured } from '../../desktop-app/store-controller/managed-viewer-route-policy';

/** Main-only lease created after actual original guest authority is proved.
 * IDs, health, VM inventory and this TypeScript interface never grant authority.
 * The native adapter must settle its owned relay process on close, not the VM. */
export interface CustomerWindowsGuestUiLease {
  input: Writable;
  output: Readable;
  sdkToken: Buffer;
  /** Native-only fresh authorization. Never supplied by renderer/HTTP input. */
  renewSdkToken?():Promise<Buffer>;
  assertLive(): Promise<void>;
  close(): Promise<void>;
  isLive?(): boolean;
  onInvalidated?(listener:()=>void):()=>void;
}
const channelPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Frame = {kind:'open'|'opened'|'end'|'close'|'pause'|'resume'|'renew-lease'|'renewed';channel:string}|{kind:'data';channel:string;data:string};

/** One native guest process multiplexes assets, HTTP streams and WebSockets.
 * There is no unguarded host TCP tunnel to a guest-local authenticated API. */
class GuestChannels {
  private readonly channels = new Map<string, Duplex>();
  private pending = '';
  private ended = false;
  private renewal?:{channel:string;finish(error?:Error):void};
  private readonly progress={hostOpens:0,hostBytes:0,guestOpens:0,guestBytes:0,relayRenewals:0,invalidFrames:0,closed:false,httpFailures:0,lastHttpFailure:null as string|null};
  recordHttpFailure(error:NodeJS.ErrnoException){const code=error.code??'';this.progress.httpFailures++;this.progress.lastHttpFailure=/^[A-Z][A-Z0-9_]{1,64}$/.test(code)?code:'unclassified';this.report();}
  private report(){try{this.observe?.({...this.progress,activeChannels:this.channels.size});}catch{/* Passive diagnosis cannot authorize or interrupt a channel. */}}
  constructor(private readonly lease: CustomerWindowsGuestUiLease, private readonly failed:()=>void,private readonly observe?:(value:object)=>void) {
    lease.output.setEncoding('utf8');
    lease.output.on('data', (chunk:string) => {
      try {
        this.pending += chunk;
        let at:number;
        while ((at=this.pending.indexOf('\n'))>=0) {
          if(at>65536) throw Error();
          const line=this.pending.slice(0,at);this.pending=this.pending.slice(at+1);
          this.receive(JSON.parse(line));
        }
        if(this.pending.length>65536)throw Error();
      } catch { this.progress.invalidFrames++;this.report();this.destroy();this.failed(); }
    });
    lease.output.once('end',()=>{this.destroy();this.failed();});
    lease.output.once('error',()=>{this.destroy();this.failed();});
    lease.input.once('error',()=>{this.destroy();this.failed();});
  }
  private send(frame:Frame,done?:(error?:Error|null)=>void):void {
    if(this.ended){done?.(new Error('Guest view detached'));return;}
    if(frame.kind==='open')this.progress.hostOpens++;if(frame.kind==='data')this.progress.hostBytes+=frame.data.length;this.report();
    const bytes=Buffer.from(JSON.stringify(frame)+'\n');
    if(this.lease.input.writableLength+bytes.length>8*1024*1024){this.destroy();this.failed();done?.(new Error('Guest view transport saturated'));return;}
    this.lease.input.write(bytes,()=>{bytes.fill(0);done?.();});
  }
  private receive(value:unknown):void {
    const v=value as Frame;
    if(!v||typeof v!=='object'||Array.isArray(v)||!channelPattern.test(v.channel)||!['opened','data','end','close','renewed'].includes(v.kind)||
      Object.keys(v).sort().join(',')!==(v.kind==='data'?'channel,data,kind':'channel,kind'))throw Error();
    if(v.kind==='renewed'){
      if(this.renewal?.channel!==v.channel)throw Error();
      this.progress.relayRenewals++;this.report();this.renewal.finish();return;
    }
    if(v.kind==='opened')this.progress.guestOpens++;if(v.kind==='data')this.progress.guestBytes+=v.data.length;this.report();
    const stream=this.channels.get(v.channel);if(!stream)return;
    if(v.kind==='data') {
      if(typeof v.data!=='string'||v.data.length>43692||! /^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw Error();
      const bytes=Buffer.from(v.data,'base64');
      if(bytes.length>32768||bytes.toString('base64')!==v.data)throw Error();
      if(!stream.push(bytes))this.send({kind:'pause',channel:v.channel});
    }else if(v.kind==='end')stream.push(null);
    else if(v.kind==='close'){
      this.channels.delete(v.channel);
      // A native remoting batch can deliver data and close before HTTP's next-tick
      // socket listener attaches. Drain buffered response bytes before teardown.
      stream.push(null);stream.end();
    }
    else stream.emit('connect');
  }
  connect():Duplex {
    if(this.ended||this.channels.size>=32)throw Object.assign(new Error('Guest view transport unavailable'),{code:this.ended?'AGLIT_GUEST_VIEW_DETACHED':'AGLIT_GUEST_CHANNEL_LIMIT'});
    const channel=randomUUID(),self=this;
    const stream=new Duplex({allowHalfOpen:true,readableHighWaterMark:65536,writableHighWaterMark:65536,
      read(){self.send({kind:'resume',channel});},
      write(chunk:Buffer,_encoding,done){
        let offset=0;
        const next=(error?:Error|null)=>{if(error){done(error);return;}if(offset>=chunk.length){done();return;}
          const piece=chunk.subarray(offset,offset+32768);offset+=piece.length;self.send({kind:'data',channel,data:piece.toString('base64')},next);};next();
      },
      final(done){self.send({kind:'end',channel},done);},
      destroy(error,done){self.channels.delete(channel);self.send({kind:'close',channel});done(error);},
    });
    // Node's HTTP client expects the Socket API, although this transport is an
    // authenticated stdio Duplex rather than a host network socket.
    Object.assign(stream,{setNoDelay:()=>stream,setKeepAlive:()=>stream,setTimeout:()=>stream,ref:()=>stream,unref:()=>stream});
    stream.on('error',()=>{});this.channels.set(channel,stream);this.send({kind:'open',channel});return stream;
  }
  renew():Promise<void>{
    if(this.ended||this.renewal)return Promise.reject(Error('Original native relay renewal unavailable'));
    return new Promise<void>((resolve,reject)=>{
      const channel=randomUUID(),timer=setTimeout(()=>finish(Error('Native relay renewal acknowledgement unavailable')),8000);
      const finish=(error?:Error)=>{clearTimeout(timer);this.renewal=undefined;error?reject(error):resolve();};
      this.renewal={channel,finish};this.send({kind:'renew-lease',channel},error=>{if(error&&this.renewal?.channel===channel)finish(error);});
    });
  }
  destroy():void {if(this.ended)return;this.ended=true;this.renewal?.finish(Error('Original native relay detached'));this.progress.closed=true;this.report();for(const s of this.channels.values())s.destroy();this.channels.clear();this.pending='';}
}

export async function openCustomerWindowsGuestUi(lease:CustomerWindowsGuestUiLease,observe?:(value:object)=>void):Promise<{
  url:string;token:string;detach():Promise<void>;renew():Promise<void>;isLive():boolean;onInvalidated(listener:()=>void):()=>void;
  requestNativePipelineExchange:NonNullable<CustomerHostProductConnection['requestNativePipelineExchange']>;
}> {
  await lease.assertLive();
  if(!Buffer.isBuffer(lease.sdkToken)||! /^[A-Za-z0-9._~-]{16,8190}$/.test(lease.sdkToken.toString('utf8'))) {
    lease.sdkToken.fill(0);await lease.close();throw new Error('Original guest viewer authorization unavailable');
  }
  const capability=randomBytes(32);let expiresAt=Date.now()+15*60*1000,renewAt=Date.now()+10*60*1000;
  const sockets=new Set<Socket>();let detachPromise:Promise<void>|undefined;
  let server:ReturnType<typeof createServer>|undefined;
  const listeners=new Set<()=>void>();
  let revoked=false;
  let renewing:Promise<void>|undefined;
  let expiry:ReturnType<typeof setTimeout>|undefined;
  let renewal:ReturnType<typeof setInterval>|undefined;
  const invalidate=()=>{if(revoked)return;revoked=true;for(const listener of listeners){try{listener();}catch{/* Presentation cannot interrupt relay closure. */}}};
  const unsubscribe=lease.onInvalidated?.(invalidate);
  const detach=()=>detachPromise??=(async()=>{
    invalidate();unsubscribe?.();clearTimeout(expiry);if(renewal)clearInterval(renewal);capability.fill(0);channels.destroy();
    for(const socket of sockets)socket.destroy();
    if(server?.listening)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    // Join an actual native reauthorization before closing its original lease.
    // A late token must be erased, never published into a detached proxy.
    await renewing?.catch(()=>undefined);lease.sdkToken.fill(0);
    await lease.close();
  })();
  const channels=new GuestChannels(lease,()=>{void detach().catch(()=>{});},observe);
  const armExpiry=()=>{clearTimeout(expiry);expiry=setTimeout(()=>{void detach().catch(()=>{});},Math.max(0,expiresAt-Date.now()));expiry.unref();};
  armExpiry();
  const renew=():Promise<void>=>{
    if(detachPromise||revoked||Date.now()>=expiresAt||!lease.renewSdkToken)return Promise.reject(Error('Original native viewer renewal unavailable'));
    return renewing??=(async()=>{
      let next:Buffer|undefined;
      try{
        await lease.assertLive();next=await lease.renewSdkToken!();
        if(!Buffer.isBuffer(next)||!/^[A-Za-z0-9._~-]{16,8190}$/.test(next.toString('utf8')))throw Error('Fresh native guest viewer authorization required');
        await lease.assertLive();
        if(detachPromise||revoked||Date.now()>=expiresAt)throw Error('Original native viewer expired during renewal');
        // Renew every layer only after fresh native authorization. An unchanged
        // host proxy must not outlive the guest relay's independent deadline.
        await channels.renew();
        await lease.assertLive();
        if(detachPromise||revoked||Date.now()>=expiresAt)throw Error('Original native viewer expired during renewal');
        const previous=lease.sdkToken;lease.sdkToken=next;next=undefined;previous.fill(0);
        expiresAt=Date.now()+15*60*1000;renewAt=Date.now()+10*60*1000;armExpiry();
      }finally{next?.fill(0);}
    })().finally(()=>{renewing=undefined;});
  };
  const renewOrDetach=async()=>{try{await renew();}catch(error){void detach().catch(()=>{});throw error;}};
  if(lease.renewSdkToken){
    renewal=setInterval(()=>{if(!detachPromise&&!renewing&&Date.now()>=renewAt)void renewOrDetach().catch(()=>{});},1000);renewal.unref();
  }
  // Main-only capability: renderer proxy traffic never receives SDK injection
  // for this route. The original enrolled relay and protected SDK token remain
  // inside this closure; no new credential, listener or guest identity is made.
  const requestNativePipelineExchange:NonNullable<CustomerHostProductConnection['requestNativePipelineExchange']>=async(input,signal)=>{
    const value=parseCustomerHostPipelineExchangeInput(input),operation=customerHostPipelineOperation();
    await lease.assertLive();
    if(detachPromise||revoked||Date.now()>=expiresAt||signal.aborted)throw Error('Original native pipeline relay unavailable');
    const body=Buffer.from(JSON.stringify(value));
    if(body.length>2*1024*1024){body.fill(0);throw Error('Native pipeline exchange exceeds bound');}
    try{
      const result=await new Promise<ReturnType<typeof parseCustomerHostPipelineExchangeResult>>((resolve,reject)=>{
        const chunks:Buffer[]=[];let length=0;
        const native=request({host:'127.0.0.1',port:49117,path:operation.path,method:operation.method,
          signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
          headers:{'content-type':'application/json','content-length':body.length,'x-aglit-sdk-authorization':lease.sdkToken.toString('utf8')},
          createConnection:()=>channels.connect() as Socket},response=>{
            response.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>2*1024*1024)native.destroy(Error('Native pipeline response exceeds bound'));else chunks.push(chunk);});
            response.once('aborted',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
            response.once('error',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
            response.once('end',()=>{
              try{
                if(response.statusCode!==200)throw Error();
                const parsed=parseCustomerHostPipelineExchangeResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                if(parsed.action!==value.action||parsed.leaseId!==value.leaseId||
                  value.action!=='poll'&&(parsed.action==='poll'||parsed.receiptId!==value.receiptId||parsed.admissionSha256!==value.admissionSha256))throw Error();
                resolve(parsed);
              }catch{reject(Error('Native pipeline exchange binding unavailable'));}
              finally{for(const chunk of chunks)chunk.fill(0);}
            });
          });
        native.once('error',()=>reject(Error('Native pipeline exchange outcome unconfirmed')));
        native.setTimeout(8000,()=>native.destroy(Error('Native pipeline exchange deadline')));
        native.end(body);
      });
      await lease.assertLive();
      if(detachPromise||revoked||Date.now()>=expiresAt||signal.aborted)throw Error('Original native pipeline relay changed');
      return result;
    }finally{body.fill(0);}
  };
  const authorize=async(headers:IncomingHttpHeaders)=>{
    if(detachPromise||Date.now()>=expiresAt)return false;
    const supplied=headers['x-aglit-local-guest-token'];
    if(typeof supplied!=='string'||! /^[a-f0-9]{64}$/.test(supplied))return false;
    const bytes=Buffer.from(supplied,'hex');const valid=timingSafeEqual(bytes,capability);bytes.fill(0);
    if(!valid)return false;
    await lease.assertLive();return !detachPromise&&Date.now()<expiresAt;
  };
  const guestHeaders=(method:string,target:string,input:IncomingHttpHeaders)=>{
    if(!target.startsWith('/')||target.startsWith('//')||target.includes('\\'))throw new Error('Guest-local route required');
    const url=new URL(target,'http://127.0.0.1:49117');
    const headers:IncomingHttpHeaders={...input,host:'127.0.0.1:49117'};
    delete headers['x-aglit-local-guest-token'];delete headers['x-aglit-sdk-authorization'];
    // Existing guest auth remains authoritative for unknown, OAuth and remote
    // routes. Only generated schema SDK routes receive the guest-owner token.
    if(!url.pathname.startsWith('/remote-access/')&&managedViewerSdkSecured(method,url.pathname))
      headers['x-aglit-sdk-authorization']=lease.sdkToken.toString('utf8');
    const approval = headers[ANYWHERE_ACCESS_APPROVAL_HEADER];
    delete headers[ANYWHERE_ACCESS_APPROVAL_HEADER];
    if (approval !== undefined) {
      if (method !== 'PUT' || !/^\/(?:api\/)?system\/settings\/anywhere-access$/.test(url.pathname) ||
        typeof headers['x-aglit-sdk-authorization'] !== 'string') throw Error('Local settings approval scope denied');
      headers[ANYWHERE_ACCESS_APPROVAL_HEADER] = forwardAnywhereAccessApproval(capability.toString('hex'),
        headers['x-aglit-sdk-authorization'] as string, approval);
    }
    return headers;
  };
  server=createServer(async(req,res)=>{
    try {
      if(!await authorize(req.headers)){res.writeHead(401);res.end();return;}
      const upstream=request({host:'127.0.0.1',port:49117,path:req.url,method:req.method,
        // Browser keep-alive belongs to the Host connection. Each native HTTP
        // channel owns one request; retaining guest keep-alive exhausts the
        // bounded multiplexor and prevents subsequent chat/stream requests.
        headers:{...guestHeaders(req.method??'GET',req.url??'/',req.headers),connection:'close'},
        createConnection:()=>channels.connect() as Socket},response=>{
          res.writeHead(response.statusCode??502,response.headers);response.pipe(res);
        });
      upstream.on('error',error=>{channels.recordHttpFailure(error);if(!res.headersSent)res.writeHead(502);res.end();});
      req.on('aborted',()=>upstream.destroy());res.on('close',()=>upstream.destroy());req.pipe(upstream);
    }catch{res.writeHead(403);res.end();}
  });
  server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  server.on('upgrade',async(req,socket,head)=>{
    try {
      if(!await authorize(req.headers)){socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;}
      const upstream=request({host:'127.0.0.1',port:49117,path:req.url,method:'GET',
        headers:guestHeaders('GET',req.url??'/',req.headers),createConnection:()=>channels.connect() as Socket});
      upstream.once('upgrade',(response,remote,remoteHead)=>{
        let responseHead=`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`;
        for(let i=0;i<response.rawHeaders.length;i+=2)responseHead+=response.rawHeaders[i]+': '+response.rawHeaders[i+1]+'\r\n';
        socket.write(responseHead+'\r\n');if(remoteHead.length)socket.write(remoteHead);if(head.length)remote.write(head);
        remote.on('error',()=>socket.destroy());socket.on('error',()=>remote.destroy());socket.on('close',()=>remote.destroy());
        remote.pipe(socket);socket.pipe(remote);
      });
      upstream.once('response',()=>socket.destroy());upstream.once('error',()=>socket.destroy());socket.once('close',()=>upstream.destroy());upstream.end();
    }catch{socket.destroy();}
  });
  try {
    await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(0,'127.0.0.1',resolve);});
    const address=server.address();if(!address||typeof address==='string')throw Error();
    await lease.assertLive();return {requestNativePipelineExchange,renew:renewOrDetach,url:`http://127.0.0.1:${address.port}`,token:capability.toString('hex'),detach,isLive:()=>!revoked&&!detachPromise&&Date.now()<expiresAt&&lease.isLive?.()===true,onInvalidated:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};}};
  }catch(error){await detach();throw error;}
}
import { ANYWHERE_ACCESS_APPROVAL_HEADER, forwardAnywhereAccessApproval } from '../../host-setup-shared/src/native/anywhere-access-approval';
