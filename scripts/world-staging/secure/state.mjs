// Read only. No command in this tool changes Serve or Funnel.
import {execFileSync} from 'node:child_process'
import {checkState} from './policy.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const [env,dns,mode,baseline]=process.argv.slice(2)
assert(['private','public'].includes(mode))
const read=kind=>JSON.parse(execFileSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  [kind,'status','--json'],{encoding:'utf8'}))
const state=read('serve')
assert.deepEqual(read('funnel'),state)
checkState(env,state,dns,mode==='public')
if(mode==='public'){
  const before=JSON.parse(fs.readFileSync(baseline))
  checkState(env,before,dns,false)
  assert.deepEqual({...before,AllowFunnel:state.AllowFunnel},state)
}
console.log(JSON.stringify(state,null,2))
