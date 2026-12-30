import net from 'node:net'
import {spawn} from 'node:child_process'
import fs from 'node:fs'

const guest=process.argv[2]==='guest'
const port={dev:58282,staging:58182,production:58382,test:58482}[process.argv[2]]
if(!guest&&!Number.isInteger(port)) throw Error('environment required')
if(!guest)fs.writeFileSync('vm.lock','dirty\n',{flag:'r+'})
const vm=guest?null:spawn('./boot',[],{stdio:['pipe','pipe','ignore'],env:{}})
const input=guest?process.stdin:vm.stdout, output=guest?process.stdout:vm.stdin
const streams=new Map(), ready=new Set()
const windowSize=65536, frame=8192
let stopping=false, game, id=0, outstanding=0, pending='', scheduled=false, pulse=Date.now(), lines=0, acks=0, writes=0
const fail=()=>process.exit(1)
if(vm){
  process.on('exit',()=>vm.kill())
  process.once('SIGTERM',()=>{stopping=true;send('!stop');setTimeout(fail,18000)})
  vm.once('exit',fail)
}
function send(line,ack=false){
  if(output.writableLength+line.length+1>262144||++writes>2048||(ack&&++acks>512))fail()
  output.write(line+'\n',err=>{if(err)fail();writes--;if(ack)acks--})
}
function schedule(){
  if(scheduled||!ready.size||output.writableNeedDrain)return
  scheduled=true
  setImmediate(()=>{
    scheduled=false
    if(output.writableNeedDrain||!ready.size)return
    const item=ready.values().next().value
    ready.delete(item)
    const {s,key,credit}=item
    if(!item.closing&&!s.destroyed&&credit&&s.readableLength){
      const buf=s.read(Math.min(frame,credit,s.readableLength))
      if(buf){
        item.credit-=buf.length
        send(key+':'+buf.toString('base64'))
        if(!s.readableLength)s.read(0)
        wake(item)
      }
    }
    schedule()
  })
}
output.on('drain',schedule)
function wake(item){
  if(!item.closing&&item.credit&&item.s.readableLength&&!item.s.destroyed){
    ready.add(item)
    schedule()
  }
}
function attach(key,s){
  if(streams.size>=128||streams.has(key))fail()
  const item={key,s,credit:windowSize,buffered:0,closing:false}
  streams.set(key,item)
  s.on('error',()=>s.destroy())
  s.once('close',()=>{
    ready.delete(item)
    streams.delete(key)
    clearTimeout(item.deadline)
    if(!item.closing)send(key+':-')
  })
  s.on('readable',()=>{if(s.readableLength)wake(item);else s.read(0)})
  s.once('end',()=>{if(!s.destroyed)s.end()})
}
setInterval(()=>{lines=0},1000)
if(guest){
  function start(){
    const child=game=spawn('/usr/bin/node',['--permission','--allow-fs-read=/game','--allow-fs-read=/data',
      '--allow-fs-write=/data','--disable-sigusr1','--max-old-space-size=160','server/index.mjs'],
      {cwd:'/game',uid:1001,gid:1001,env:{PORT:'8080',AGLIT_DATA_DIR:'/data'},stdio:'ignore'})
    child.once('exit',()=>{if(stopping)process.exit(0);send('!exit');setTimeout(start,750)})
    setTimeout(()=>{
      if(child.exitCode!==null||child.signalCode)return
      const status=fs.readFileSync('/proc/'+child.pid+'/status','utf8')
      if(!/^CapEff:\s+0+$/m.test(status)||!/^Uid:\s+1001\s+1001\s+1001\s+1001$/m.test(status))fail()
      send('!restricted')
    },500)
  }
  start()
  setInterval(()=>send('!pulse'),3000)
}else{
  setInterval(()=>{if(Date.now()-pulse>25000)fail()},5000)
  net.createServer(s=>{
    if(streams.size>=128)return s.destroy()
    if(++id>999999999)fail()
    send(id+':+')
    attach(String(id),s)
  }).listen(port,'127.0.0.1')
}
function receive(line){
  if(guest&&line==='!stop'){
    stopping=true
    if(game.exitCode!==null||game.signalCode)process.exit(0)
    game.kill('SIGTERM')
    return
  }
  if(!guest&&stopping&&line==='!clean'){fs.writeFileSync('vm.lock','clean\n',{flag:'r+'});console.error('!clean');process.exit(0)}

  if(!guest&&line==='!pulse'){pulse=Date.now();return}
  if(!guest&&(line==='!restricted'||line==='!exit')){
    if(++lines<=3)console.error(line)
    return
  }
  const match=/^([1-9]\d{0,8}):([^\n]*)$/.exec(line)
  if(!match){
    if(guest||/^\d+:/.test(line))fail()
    return // discard kernel chatter, never log arbitrary guest text
  }
  const [,key,value]=match
  if(guest&&value==='+'){attach(key,net.connect(8080,'127.0.0.1'));return}
  if(value==='-'){
    const item=streams.get(key)
    if(!item||item.closing)return
    item.closing=true
    ready.delete(item)
    item.deadline=setTimeout(()=>item.s.destroy(),6000)
    item.s.end()
    return
  }
  const item=streams.get(key)
  if(value.startsWith('@')){
    if(!/^@[1-9]\d{0,3}$/.test(value))fail()
    const n=Number(value.slice(1))
    if(n>frame)fail()
    if(!item||item.closing)return
    if(item.credit+n>windowSize)fail()
    item.credit+=n
    wake(item)
    return
  }
  if(!value.length||value.length>10924||value.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))fail()
  const data=Buffer.from(value,'base64')
  if(!data.length||data.length>frame||data.toString('base64')!==value)fail()
  if(!item||item.closing)return
  if((item.buffered+=data.length)>windowSize||(outstanding+=data.length)>4194304)fail()
  item.s.write(data,err=>{
    outstanding-=data.length
    item.buffered-=data.length
    if(!err&&!item.closing&&streams.get(key)===item)send(key+':@'+data.length,true)
  })
}
input.on('data',buf=>{
  if(buf.length>262144)fail()
  pending+=buf.toString('latin1')
  const records=pending.split('\n')
  pending=records.pop()
  if(pending.length>10934)fail()
  for(const line of records){
    if(line.length>10934)fail()
    receive(line)
  }
})
