import http from 'node:http'
import crypto from 'node:crypto'
import os from 'node:os'
import {readFileSync} from 'node:fs'
const gameOrigin=readFileSync('/game/server/origin','utf8').trim()
if(new URL(gameOrigin).origin!==gameOrigin || !gameOrigin.startsWith('https://')) throw Error('Invalid origin')
const server = http.createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store')
  if(req.url==='/health') return res.end(JSON.stringify({
    pid:process.pid,uid:process.getuid(),interfaces:Object.keys(os.networkInterfaces()),
    uptime:Math.round(process.uptime()),version:process.version
  }))
  if(req.url!=='/') {res.writeHead(404); return res.end()}
  res.setHeader('Content-Security-Policy',"frame-ancestors 'self' https://staging.aglit.ai")
  res.setHeader('Content-Type','text/html; charset=utf-8')
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Aglit World · Staging</title>
<style>body{background:#101f2a;color:#eef;font:20px system-ui;margin:15vh 10%}small{letter-spacing:.16em;color:#77e6bb}h1{font-size:clamp(36px,7vw,100px);margin:.3em 0}p{color:#c5d5e3}</style>
<small>STAGING / NETWORK CHECK</small><h1>Aglit World</h1><p id="state">Connecting…</p>
<script>const s=new WebSocket('wss://'+location.host+'/ws');s.onopen=()=>s.send('ready');s.onmessage=e=>{if(e.data==='ready')document.querySelector('p').textContent='Connected · Echo received'};s.onclose=()=>document.querySelector('p').textContent='Disconnected'</script>`)
})
server.on('upgrade',(req,s)=>{
  if(req.headers.origin!==gameOrigin) return s.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  const key=req.headers['sec-websocket-key']
  if(req.url!=='/ws'||!key||req.headers.upgrade?.toLowerCase()!=='websocket') return s.destroy()
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
  let buf=Buffer.alloc(0)
  s.on('error',()=>s.destroy())
  s.on('data',data=>{
    buf=Buffer.concat([buf,data])
    while(buf.length>=6){
      const n=buf[1]&127, op=buf[0]
      if(!(buf[1]&128)||n>125||![129,130,136,137,138].includes(op))return s.destroy()
      if(buf.length<n+6)return
      const payload=buf.subarray(6,n+6)
      for(let i=0;i<n;i++)payload[i]^=buf[2+i%4]
      if(op!==138)s.write(Buffer.concat([Buffer.from([op===137?138:op,n]),payload]))
      buf=buf.subarray(n+6)
      if(op===136)return s.end()
    }
  })
})
server.listen(8080,'127.0.0.1')
