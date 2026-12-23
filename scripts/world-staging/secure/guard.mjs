// Run separately from the service account. Only reads routing configuration.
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
const read=kind=>JSON.parse(execFileSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  [kind,'status','--json'],{encoding:'utf8',timeout:3500,maxBuffer:131072,stdio:['ignore','pipe','ignore']}))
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
