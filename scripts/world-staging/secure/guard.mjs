// Run separately from the service account. Only reads routing configuration.
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {checkState} from './policy.mjs'
const [env,mode]=process.argv.slice(2)
assert(['private','public'].includes(mode))
assert(mode==='private'||env==='production')
const cfg=JSON.parse(fs.readFileSync('trust.json'))
assert.equal(cfg.env,env)
const dns=new URL(cfg.origin).hostname
// Pin a reviewed, root-only copy. Never execute the mutable Applications bundle.
const cli='/Library/Aglitica/'+env+'/operator/Tailscale.app/Contents/MacOS/Tailscale'
function checkedCLI(){
  let path=''
  for(const part of cli.slice(1).split('/')){
    path+='/'+part
    const st=fs.lstatSync(path)
    assert(st.uid===0 && !(st.mode&0o022) && (path===cli?st.isFile():st.isDirectory()))
  }
  const st=fs.statSync(cli,{bigint:true})
  if(st.ino!==last?.ino||st.ctimeNs!==last?.ctimeNs){
    assert.equal(createHash('sha256').update(fs.readFileSync(cli)).digest('hex'),cfg.cliSHA256)
    last=st
  }
  return cli
}
let last
const read=kind=>JSON.parse(execFileSync(checkedCLI(),
  [kind,'status','--json'],{encoding:'utf8',timeout:3500,maxBuffer:131072,stdio:['ignore','pipe','ignore'],
    env:{HOME:'/var/root',PATH:'/usr/bin:/bin'}}))
function refresh(){
  try {
    const state=read('serve')
    assert.deepEqual(read('funnel'),state)
    const before=JSON.parse(fs.readFileSync('private.json'))
    checkState(env,before,dns,false)
    checkState(env,state,dns,mode==='public')
    assert.deepEqual(mode==='public'?{...before,AllowFunnel:state.AllowFunnel}:before,state)
    const policy=JSON.parse(fs.readFileSync('trust.json'))
    const m=JSON.parse(fs.readFileSync('manifest.json'))
    assert.equal(policy.origin,cfg.origin)
    assert.equal(policy.env,env)
    assert.equal(m.env,env)
    assert.equal(m.public===true,mode==='public')
    assert.equal(policy.public===true,mode==='public')
    assert.equal(m.origin,cfg.origin)
    assert.deepEqual(m.runtime,policy.runtime)
    assert.deepEqual(m.frames,policy.frames)
    assert(policy.approved.includes(m.hash)&&![m.hash,m.version].some(v=>policy.blocked.includes(v)))
    fs.writeFileSync('route.new',env+' '+m.hash,{flag:'wx',mode:0o644})
    fs.chmodSync('route.new',0o644)
    fs.renameSync('route.new','route')
  }catch{
    fs.rmSync('route',{force:true})
    console.error('Route or release check failed')
  }
}
refresh()
setInterval(refresh,5000)
