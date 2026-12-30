import http from 'node:http'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {target,visitor} from './policy.mjs'
import {pathToFileURL} from 'node:url'

export function gateway({env,origin,files,frames=[],publicMode=false,port=target(env).bridge,allowed=()=>false,loginPort=0,sendMs=25000}){
  const host=new URL(origin).host
  if(new URL(origin).origin!==origin||!origin.startsWith('https://'))throw Error('bad origin')
  let reserved=0
  const clients=new Map(), counts={page:0,ws:0}, connections=new Set()
  function admit(req,out,head){
    const ws=head!==undefined
    const socket=req.socket

    function deny(status){
      if(ws)socket.end('HTTP/1.1 '+status+' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      else if(!out.headersSent)out.writeHead(status,{connection:'close'}).end()
      else out.destroy()
    }
    const h=req.headers
    if('tailscale-funnel-request' in h && !(env==='production'&&publicMode===true))return deny(403)
    if(!allowed()||fs.existsSync('draining'))return deny(503)
    const key=visitor(env,h)
    if(!key||socket.remoteAddress!=='127.0.0.1'||h.host!==host||
      (h.origin!==undefined&&h.origin!==origin)||h['transfer-encoding']!==undefined)return deny(403)
    const kind=ws?'ws':'page',now=Date.now()
    let c=clients.get(key)
    if(!c){
      if(clients.size>=4096)return deny(429)
      clients.set(key,c={page:0,ws:0,start:now,n:0,joins:0})
    }
    if(now-c.start>=10000){c.n=0;c.joins=0;c.start=now}
    if((ws?++c.joins>12:++c.n>180)||c[kind]>=(ws?4:8)||counts[kind]>=(ws?(env==='production'?16:80):32))return deny(429)
    const method=req.method,raw=req.url
    // Only a well-formed invitation can carry a query to the game page.
    const url=/^\/\?room=[A-Z0-9]{8}(?:&with=[\w-]{16,32})?$/.test(raw)?'/':raw
    const health=url==='/health'
    const save=/^\/save(?:\?rev=[1-9]\d{0,8}|\/(?:status|start|recovery|recover|forget))?$/.test(url)
    const callback=/^\/auth\/callback\?[A-Za-z0-9%_=&.-]{1,1536}$/.test(url)
    const auth=loginPort&&env==='production'&&(callback||/^\/auth\/(?:status|logout|name|journey|link|login\?provider=(?:google|apple|email))$/.test(url))
    const api=!ws&&(save||auth)
    const length=Number(h['content-length']||0)
    if(ws?url!=='/ws':!api&&!health&&!Object.hasOwn(files,url))return deny(404)
    const read=callback||url==='/auth/status'||url==='/save/status'||url.startsWith('/save?')
    if(api?(url==='/save'?!['GET','PUT'].includes(method):method!==(read?'GET':'POST')):method!=='GET')return deny(405)
    if(length>(save?786432:512))return deny(413)
    if(length&&method==='GET')return deny(400)
    const headers={host,'x-forwarded-for':h['x-forwarded-for']}
    const name=save?'__Host-aglitica':'__Host-aglitica-login'
    if(api){
      if(!callback&&h['sec-fetch-site']&&h['sec-fetch-site']!=='same-origin')return deny(403)
      if(method!=='GET'){
        if(h.origin!==origin)return deny(403)
        if((length||save)&&!/^application\/json(?:;.*)?$/i.test(h['content-type']||''))return deny(415)
        Object.assign(headers,{origin,'content-length':length,'content-type':'application/json'})
      }
      const cookies=(h.cookie||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='))
      if(cookies.length){
        if(cookies.length!==1||!/^[\w-]{43}$/.test(cookies[0].slice(name.length+1)))return deny(400)
        headers.cookie=cookies[0]
      }
    }
    if(ws){
      if(h.origin!==origin||h.upgrade?.toLowerCase()!=='websocket'||h['sec-websocket-version']!=='13'||
         !/^[a-zA-Z0-9+/]{22}==$/.test(h['sec-websocket-key'])||head.length>8192)return deny(403)
      Object.assign(headers,{connection:'Upgrade',upgrade:'websocket',origin,
        'sec-websocket-key':h['sec-websocket-key'],'sec-websocket-version':'13'})
    }
    const bytes=api?1048576:(ws||health)?0:files[url].size
    if(reserved+bytes>64*1024*1024)return deny(503)
    reserved+=bytes
    c[kind]++;counts[kind]++
    const up=http.request({host:'127.0.0.1',port:auth?loginPort:port,method,path:url,headers,agent:false,maxHeaderSize:8192})
    let finished=false
    function fail(){if(!finished){finished=true;deny(502)}up.destroy()}
    up.on('error',fail)
    up.setTimeout(25000,fail)
    const deadline=setTimeout(()=>{socket.destroy();up.destroy()},sendMs)
    function release(){
      finished=true;clearTimeout(deadline);up.destroy()
      reserved-=bytes
      c[kind]--;counts[kind]--
    }
    out.once('close',release)
    up.on('response',r=>{
      if(ws||(!api&&r.statusCode!==200)){r.destroy();return fail()}
      const info=files[url],chunks=[]
      let size=0
      r.on('error',fail)
      r.on('data',chunk=>{
        size+=chunk.length
        if(size>(health?4096:bytes)){r.destroy();return fail()}
        if(chunks.length>=8192)return fail()
        chunks.push(chunk)
      })
      r.on('end',()=>{
        if(finished)return
        const data=Buffer.concat(chunks)
        if(api){
          const status=r.statusCode
          const clean={'content-type':'application/json','cache-control':'private, no-store',
            'referrer-policy':'no-referrer','x-content-type-options':'nosniff',
            'content-security-policy':"default-src 'none'; frame-ancestors 'none'"}
          if(auth&&[302,303].includes(status)){
            const dest=r.headers.location||''
            if(dest!=='/'&&!/^https:\/\/aglit\.ai\/auth\/(?:providers\/(?:google|apple)\/start|game\/start)\?[^\s#]+$/.test(dest))return fail()
            clean.location=dest
          }else{
            if(![200,400,401,403,404,405,409,413,415,422,429,503,507].includes(status))return fail()
            try{JSON.parse(data)}catch{return fail()}
          }
          const cookies=r.headers['set-cookie']
          if(cookies){
            const [pair,...attrs]=cookies[0].split(';').map(x=>x.trim())
            const token=pair.slice(name.length+1)
            const age=attrs.find(x=>/^Max-Age=\d{1,9}$/.test(x))
            if(cookies.length!==1||!pair.startsWith(name+'=')||!age||!(token===''||/^[\w-]{43}$/.test(token)))return fail()
            clean['set-cookie']=pair+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+
              Math.min(token?Number(age.slice(8)):0,save?31536000:600)
          }
          finished=true
          out.writeHead(status,clean)
          out.end(clean.location?'':data)
          return
        }
        if(health){
          try{if(JSON.parse(data).ok!==true)return fail()}catch{return fail()}
        }else if(size!==info.size||createHash('sha256').update(data).digest('hex')!==info.sha256)return fail()
        finished=true
        out.writeHead(200,{'content-type':health?'application/json':info.type,
          'content-security-policy':"frame-ancestors 'self'"+frames.map(x=>' '+x).join(''),
          'x-content-type-options':'nosniff','cache-control':'no-store'})
        out.end(health?'{"ok":true}':data)
      })
    })
    up.on('upgrade',(r,peer,first)=>{
      const accept=createHash('sha1').update(h['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      if(!ws||finished||r.statusCode!==101||r.headers['sec-websocket-accept']!==accept){
        peer.destroy();return fail()
      }
      clearTimeout(deadline);finished=true
      peer.on('error',()=>socket.destroy())
      peer.on('close',()=>socket.destroy())
      socket.on('close',()=>peer.destroy())
      peer.setTimeout(25000,()=>peer.destroy())
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
      if(head.length)peer.write(head)
      if(first.length)socket.write(first)
      socket.pipe(peer).pipe(socket)
    })
    if(length)req.pipe(up);else up.end()
  }
  const server=http.createServer({maxHeaderSize:8192,headersTimeout:25000,requestTimeout:25000,
    connectionsCheckingInterval:1000,keepAliveTimeout:4000},admit)
  server.maxConnections=512
  server.maxRequestsPerSocket=1
  server.on('connection',s=>{
    connections.add(s)
    s.on('error',()=>s.destroy())
    s.setTimeout(25000,()=>s.destroy())
    s.once('close',()=>connections.delete(s))
  })
  server.on('upgrade',admit)
  server.on('connect',(_,s)=>s.end('HTTP/1.1 405 Refused\r\nConnection: close\r\n\r\n'))
  server.on('checkContinue',(_,res)=>res.writeHead(405,{connection:'close'}).end())
  const monitor=setInterval(()=>{
    if(!allowed())for(const s of connections)s.destroy()
    for(const [k,v] of clients)if(!v.page&&!v.ws&&Date.now()-v.start>=10000)clients.delete(k)
  },500)
  monitor.unref()
  server.once('close',()=>clearInterval(monitor))
  return server
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const env=process.argv[2], {gate}=target(env)
  const config=JSON.parse(fs.readFileSync('manifest.json'))
  if(config.env!==env||new URL(config.origin).port!==String(target(env).https))throw Error('wrong environment')
  const allowed=()=>{
    try{
      const token=env+' '+config.hash
      const age=Date.now()-fs.statSync('route').mtimeMs
      return !fs.existsSync('disabled')&&age>=0&&age<15000&&fs.readFileSync('route','utf8')===token&&
        fs.readFileSync('enabled','utf8')===token
    }
    catch{return false}
  }
  gateway({env,origin:config.origin,files:config.files,frames:config.frames,publicMode:config.public,loginPort:config.login===true?58383:0,allowed}).listen(gate,'127.0.0.1')
}
