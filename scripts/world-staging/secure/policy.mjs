import net from 'node:net'
export const targets = Object.freeze({
  dev:{bridge:58282,gate:58284,https:8446},
  staging:{bridge:58182,gate:58184,https:8443},
  production:{bridge:58382,gate:58384,https:8443}
})
export function target(env){
  if(!Object.hasOwn(targets,env))throw Error('unknown environment')
  return targets[env]
}
const tail=new net.BlockList()
tail.addSubnet('100.64.0.0',10)
tail.addSubnet('fd7a:115c:a1e0::',48,'ipv6')
export function visitor(env,h){
  target(env)
  const ip=h['x-forwarded-for']
  const family=net.isIP(ip)
  if(!family||ip.includes('%')||h['x-forwarded-proto']!=='https')return
  if(env!=='production'&&('tailscale-funnel-request' in h ||
    !tail.check(ip,family===4?'ipv4':'ipv6')))return
  if(family===4)return ip
  const name=new URL('http://['+ip+']/').hostname.slice(1,-1)
  if(name.startsWith('::ffff:'))return
  const [lo,hi]=name.split('::').map(x=>x?x.split(':'):[])
  return [...lo,...Array(8-lo.length-(hi?.length||0)).fill('0'),...(hi||[])].slice(0,4).join(':')
}
export function checkState(env,state,dns,publicMode=false){
  const {gate,https}=target(env)
  if(publicMode&&env!=='production')throw Error('private only')
  if(!/^[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net$/.test(dns))throw Error('expected a Tailscale name')
  const name=dns+':'+https
  const enabled=Object.keys(state.AllowFunnel||{}).filter(n=>state.AllowFunnel[n])
  if(enabled.length!==Number(publicMode)||(publicMode&&enabled[0]!==name))throw Error('unexpected Funnel state')
  const handlers=state.Web?.[name]?.Handlers
  if(!handlers||Object.keys(handlers).length!==1||
    JSON.stringify(handlers['/'])!==JSON.stringify({Proxy:'http://127.0.0.1:'+gate})||
    JSON.stringify(state.TCP?.[https])!=='{"HTTPS":true}')throw Error('unexpected game listener')
  if(state.Foreground||state.Services)throw Error('review additional services')
  if(env==='production'&&(Object.keys(state.Web).length!==1||Object.keys(state.TCP).length!==1))
    throw Error('dedicated Production node required')
}
