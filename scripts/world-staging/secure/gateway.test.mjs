// Local fixture only. Both listeners use ephemeral loopback ports.
import assert from 'node:assert/strict'
import http from 'node:http'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {gateway} from './gateway.mjs'
import {checkState} from './policy.mjs'

const dns='fixture.example.ts.net', host=dns+':8443', origin='https://'+host
const state={TCP:{8443:{HTTPS:true},9443:{HTTPS:true}},Web:{
  [host]:{Handlers:{'/':{Proxy:'http://127.0.0.1:58384'}}},
  [dns+':9443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:59518'}}}
}}
checkState('production',state,dns)
assert.throws(()=>checkState('production',{...state,AllowFunnel:{[dns+':9443']:true}},dns,true))
for(const env of ['dev','staging'])assert.throws(()=>checkState(env,state,dns,true))

const sockets=new Set()
function track(s){sockets.add(s);s.once('close',()=>sockets.delete(s))}
const stub=http.createServer((req,res)=>{
  assert.equal(req.url,'/health')
  res.end('{"ok":true,"internal":1}')
})
stub.on('upgrade',(req,s)=>{
  assert.equal(req.url,'/ws')
  for(const k of ['cookie','authorization','tailscale-user-login','forwarded'])assert.equal(req.headers[k],undefined)
  const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
})
stub.on('connection',track)
stub.listen(0,'127.0.0.1')
await once(stub,'listening')
const server=gateway({env:'production',origin,files:{},port:stub.address().port,allowed:()=>true})
server.listen(0,'127.0.0.1')
await once(server,'listening')
function request(ip,path='/ws',extra={}){
  const headers={host,origin,'x-forwarded-proto':'https','x-forwarded-for':ip,
    cookie:'fixture',authorization:'fixture','tailscale-user-login':'fixture',forwarded:'fixture',...extra}
  if(path==='/ws')Object.assign(headers,{connection:'Upgrade',upgrade:'websocket',
    'sec-websocket-key':'AAAAAAAAAAAAAAAAAAAAAA==','sec-websocket-version':'13',...extra})
  return new Promise((resolve,reject)=>{
    const req=http.get({hostname:'127.0.0.1',port:server.address().port,path,headers,agent:false})
    req.once('error',reject)
    req.once('upgrade',(res,s)=>{track(s);resolve(res.statusCode)})
    req.once('response',res=>{
      let body=''
      res.on('data',b=>body+=b)
      res.on('end',()=>resolve(res.statusCode===200?body:res.statusCode))
    })
  })
}
try{
  const ip='192.0.2.1'
  assert.equal(await request(ip,'/health',{'tailscale-funnel-request':'1'}),403)
  assert.equal(await request(ip,'/health/inside'),404)
  assert.equal(await request(ip,'/auth/status'),404)
  assert.equal(await request(ip,'/save/'),404)
  assert.equal(await request('','/health'),403)
  for(let n=0;n<12;n++)assert.equal(await request(ip,'/ws',{'sec-websocket-version':'12'}),403)
  assert.equal(await request(ip),429)
  for(let n=1;n<=4;n++)assert.equal(await request('2001:db8:0:1::'+n),101)
  assert.equal(await request('2001:db8:0:1::5'),429)
  for(let n=0;n<12;n++)assert.equal(await request('198.51.100.'+(n+1)),101)
  assert.equal(await request('203.0.113.1'),429)
  assert.equal(await request(ip,'/health'),'{"ok":true}')
  console.log('16 accepted, 17th refused, fifth on /64 refused, join budget enforced, health available')
}finally{
  for(const s of sockets)s.destroy()
  server.close()
  stub.close()
}

import net from 'node:net'
const login=http.createServer((req,res)=>{
  assert.equal(req.headers.authorization,undefined)
  assert.equal(req.headers.cookie, '__Host-aglitica-login='+'A'.repeat(43))
  if(req.url.startsWith('/auth/login?')){
    res.writeHead(303,{location:'https://aglit.ai/auth/game/start?target=world'})
    return res.end()
  }
  res.end('{}')
})
const file=Buffer.alloc(8*1024*1024,1)
const guest=http.createServer((req,res)=>{
  assert(!req.headers.cookie?.includes('login'))
  if(req.url==='/big')return res.end(file)
  if(req.url==='/save/start')res.setHeader('set-cookie','__Host-aglitica='+'B'.repeat(43)+'; Path=/; Max-Age=90; HttpOnly; Secure; SameSite=Lax')
  if(req.url==='/save')assert.equal(req.headers.cookie,'__Host-aglitica='+'B'.repeat(43))
  req.resume()
  res.end('{}')
})
for(const s of [login,guest]){s.listen(0,'127.0.0.1');await once(s,'listening')}
const api=gateway({env:'production',origin,files:{'/big':{size:file.length,type:'application/octet-stream',sha256:createHash('sha256').update(file).digest('hex')}},
  port:guest.address().port,loginPort:login.address().port,allowed:()=>true,sendMs:500})
api.listen(0,'127.0.0.1')
await once(api,'listening')
const port=api.address().port
const h={host,origin,'x-forwarded-for':'192.0.2.3','x-forwarded-proto':'https','content-type':'application/json',
 cookie:'__Host-aglitica='+'B'.repeat(43)+'; __Host-aglitica-login='+'A'.repeat(43)+'; unrelated=1',authorization:'fixture'}
function call(path,method='GET',extra={}){
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,method,path,agent:false,headers:{...h,...(method==='GET'?{}:{'content-length':2}),...extra}},r=>{
      r.resume();r.once('end',()=>resolve(r))
    })
    req.once('error',reject)
    req.end(method==='GET'?undefined:'{}')
  })
}
try{
 for(const path of ['/auth/status','/auth/callback?state=test&code=test','/save','/save?rev=2','/save/status'])assert.equal((await call(path)).statusCode,200,path)
 for(const path of ['/auth/logout','/auth/name','/auth/journey','/auth/link','/save/recovery','/save/recover','/save/forget'])assert.equal((await call(path,'POST')).statusCode,200,path)
 for(const provider of ['email','apple','google'])assert.equal((await call('/auth/login?provider='+provider,'POST')).statusCode,303)
 assert.equal((await call('/save','PUT')).statusCode,200)
 assert.match((await call('/save/start','POST')).headers['set-cookie'][0],/Secure; HttpOnly; SameSite=Lax/)
 assert.equal((await call('/save','PUT',{origin:'https://other.invalid'})).statusCode,403)
 assert.equal((await call('/save/status','POST')).statusCode,405)
 assert.equal((await call('/auth/login?provider=other','POST')).statusCode,404)
 assert.equal((await call('/save?rev=0')).statusCode,404)
 console.log('API methods, cookie isolation, redirect, origin and unknown routes PASS')
 const client=net.connect(port,'127.0.0.1')
 client.on('error',()=>{})
 await once(client,'connect')
 client.pause()
 client.write('GET /big HTTP/1.1\r\nHost: '+host+'\r\nX-Forwarded-For: 192.0.2.1\r\nX-Forwarded-Proto: https\r\n\r\n')
 const count=()=>new Promise(resolve=>api.getConnections((_,n)=>resolve(n)))
 await new Promise(r=>setTimeout(r,180))
 assert.equal(await count(),1)
 await new Promise(r=>setTimeout(r,700))
 assert.equal(await count(),0)
 client.destroy()
 console.log('8 MiB paused reader closed within 880 ms at 500 ms test deadline')
}finally{for(const s of [api,guest,login])s.close()}
