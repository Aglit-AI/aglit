import net from 'node:net'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
const guest=process.argv[2]==='guest'
const vm=guest?null:spawn('./boot',[],{stdio:['pipe','pipe','inherit']})
const input=guest?process.stdin:vm.stdout, output=guest?process.stdout:vm.stdin
const sockets=new Map()
let child,id=0,pending='',last=Date.now()
// Character replies. The game has no network: it may open a few streams over this line, and the host joins each one to the
// reply service on its own loopback address and to nothing else. Without the host's token file there are no replies.
const REPLY_GUEST=8790, REPLY_HOST=58190, FIRST_REPLY=1e12, REPLIES=4
const token=()=>{try{const t=fs.readFileSync('reply-token','utf8').trim();return /^[a-f0-9]{48}$/.test(t)?t:''}catch{return ''}}
let voice={},started=false
function log(line){
  if(guest)return output.write('!'+line+'\n')
  if(fs.existsSync('events')&&fs.statSync('events').size>524288)fs.renameSync('events','events.old')
  fs.appendFileSync('events',new Date().toISOString()+' '+line.slice(0,300)+'\n')
}
function start(){
  child=spawn('/usr/bin/node',['--max-old-space-size=160','server/index.mjs'],{
    cwd:'/game',uid:1001,gid:1001,env:{PORT:'8080',...voice},stdio:'ignore'})
  log('game '+child.pid)
  child.once('exit',(code,sig)=>{log('exit '+(sig||code));setTimeout(start,750)})
}
function begin(){if(!started){started=true;start()}}
// One turn per ready socket. A blocked destination holds at most WINDOW
// unacknowledged bytes, without stopping unrelated streams on the serial link.
const WINDOW=65536, FRAME=8192, ready=new Set()
let scheduled=false
function schedule(){
  if(scheduled||!ready.size||output.writableNeedDrain)return
  scheduled=true
  setImmediate(()=>{
    scheduled=false
    if(output.writableNeedDrain||!ready.size)return
    const stream=ready.values().next().value
    ready.delete(stream)
    const {key,s,credit}=stream
    if(!s.destroyed&&credit&&s.readableLength){
      const b=s.read(Math.min(FRAME,credit,s.readableLength))
      if(b){
        stream.credit-=b.length
        output.write(key+':'+b.toString('base64')+'\n')
        wake(stream)
      }
    }
    schedule()
  })
}
output.on('drain',schedule)
function wake(stream){
  if(stream.credit&&stream.s.readableLength&&!stream.s.destroyed){
    ready.add(stream)
    schedule()
  }
}
const replies=()=>[...sockets.keys()].filter(k=>Number(k)>=FIRST_REPLY).length
function attach(key,s){
  const stream={key,s,credit:WINDOW}
  sockets.set(key,stream)
  s.on('error',()=>s.destroy())
  s.on('close',()=>{
    ready.delete(stream)
    if(sockets.delete(key))output.write(key+':-\n')
  })
  s.on('readable',()=>wake(stream))
}
if(guest){
  let next=FIRST_REPLY
  net.createServer(s=>{
    if(replies()>=REPLIES)return s.destroy()
    const key=String(next++)
    output.write(key+':+\n')
    attach(key,s)
  }).listen(REPLY_GUEST,'127.0.0.1')
  log('hello')
  setTimeout(begin,2000)                                     // an older host does not answer
  setInterval(()=>{
    log('pulse')
    try {
      const rss=fs.readFileSync('/proc/'+child.pid+'/status','utf8').match(/^VmRSS:.*$/m)
      const free=fs.readFileSync('/proc/meminfo','utf8').match(/^MemAvailable:.*$/m)
      const ticks=fs.readFileSync('/proc/stat','utf8').split('\n')[0].trim().split(/\s+/).slice(1,9).map(Number)
      const total=ticks.reduce((a,b)=>a+b,0)
      if(rss&&free)log(rss[0]+' '+free[0]+' ticks '+total+' idle '+(ticks[3]+ticks[4]))
    }catch{} // child restarting
  },3000)
}else{
  log('boot '+vm.pid)
  vm.on('exit',()=>process.exit(1))
  process.on('exit',()=>vm.kill())
  process.on('SIGTERM',()=>process.exit())
  process.on('SIGUSR2',()=>output.write('kill-game\n'))
  setInterval(()=>{if(Date.now()-last>25000)process.exit(1)},5000)
  net.createServer(s=>{
    if(sockets.size>=128)return s.destroy()
    const key=String(++id)
    output.write(key+':+\n')
    attach(key,s)
  }).listen(58182,'127.0.0.1')
}
input.on('data',data=>{
  pending+=data.toString('ascii')
  if(pending.length>524288)process.exit(1)
  const lines=pending.split('\n')
  pending=lines.pop()
  for(const line of lines){
    if(guest&&line==='kill-game'){child.kill('SIGKILL');continue}
    if(!guest&&line==='!pulse'){last=Date.now();continue}
    if(!guest&&line==='!hello'){output.write('voice '+token()+'\n');continue}
    if(guest&&line.startsWith('voice ')){
      if(!started&&line.length===54)voice={AGLIT_VOICE_URL:'http://127.0.0.1:'+REPLY_GUEST,AGLIT_VOICE_TOKEN:line.slice(6)}
      begin()
      continue
    }
    const match=/^(\d+):(.*)$/.exec(line)
    if(!match){if(!guest)log(line);continue}
    const [,key,value]=match
    if(guest&&value==='+'){attach(key,net.connect(8080,'127.0.0.1'));continue}
    if(!guest&&value==='+'){
      if(Number(key)>=FIRST_REPLY&&!sockets.has(key)&&replies()<REPLIES&&token())attach(key,net.connect(REPLY_HOST,'127.0.0.1'))
      else output.write(key+':-\n')
      continue
    }
    const stream=sockets.get(key)
    if(!stream)continue
    const {s}=stream
    if(value==='-'){
      ready.delete(stream)
      sockets.delete(key)
      s.destroySoon()
    }else if(value.startsWith('@')){
      const n=Number(value.slice(1))
      if(!Number.isInteger(n)||n<=0||stream.credit+n>WINDOW)s.destroy()
      else {stream.credit+=n;wake(stream)}
    }else{
      const data=Buffer.from(value,'base64')
      s.write(data,err=>{
        if(!err&&sockets.has(key))output.write(key+':@'+data.length+'\n')
      })
    }
  }
})
