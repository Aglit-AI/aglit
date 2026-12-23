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
  for(let n=0;n<20;n++)assert.equal(await request('198.51.100.'+(n+1)),101)
  assert.equal(await request('203.0.113.1'),429)
  assert.equal(await request(ip,'/health'),'{"ok":true}')
  console.log('24 accepted, 25th refused, fifth on /64 refused, join budget enforced, health available')
}finally{
  for(const s of sockets)s.destroy()
  server.close()
  stub.close()
}
