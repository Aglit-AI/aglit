import net from 'node:net'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
const guest=process.argv[2]==='guest'
const vm=guest?null:spawn('./boot',[],{stdio:['pipe','pipe','inherit']})
const input=guest?process.stdin:vm.stdout, output=guest?process.stdout:vm.stdin
const sockets=new Map()
let child,id=0,pending='',last=Date.now()
function log(line){
  if(guest)return output.write('!'+line+'\n')
  if(fs.existsSync('events')&&fs.statSync('events').size>524288)fs.renameSync('events','events.old')
  fs.appendFileSync('events',new Date().toISOString()+' '+line.slice(0,300)+'\n')
}
function start(){
  child=spawn('/usr/bin/node',['--max-old-space-size=160','server/index.mjs'],{
    cwd:'/game',uid:1001,gid:1001,env:{PORT:'8080'},stdio:'ignore'})
  log('game '+child.pid)
  child.once('exit',(code,sig)=>{log('exit '+(sig||code));setTimeout(start,750)})
}
function attach(key,s){
  sockets.set(key,s)
  s.on('error',()=>s.destroy())
  s.on('close',()=>{if(sockets.delete(key))output.write(key+':-\n')})
  s.on('data',b=>{
    if(output.writableLength>1048576)return s.destroy()
    output.write(key+':'+b.toString('base64')+'\n')
  })
}
if(guest){
  start()
  setInterval(()=>log('pulse'),3000)
}else{
  log('boot '+vm.pid)
  vm.on('exit',()=>process.exit(1))
  process.on('exit',()=>vm.kill())
  process.on('SIGTERM',()=>process.exit())
  process.on('SIGUSR2',()=>output.write('kill-game\n'))
  setInterval(()=>{if(Date.now()-last>25000)process.exit(1)},5000)
  net.createServer(s=>{
    if(sockets.size>=64)return s.destroy()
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
    const match=/^(\d+):(.*)$/.exec(line)
    if(!match){if(!guest)log(line);continue}
    const [,key,value]=match
    if(guest&&value==='+'){attach(key,net.connect(8080,'127.0.0.1'));continue}
    const s=sockets.get(key)
    if(!s)continue
    if(value==='-'||s.writableLength>524288){sockets.delete(key);s.destroy()}
    else s.write(Buffer.from(value,'base64'))
  }
})
