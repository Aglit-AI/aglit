"use strict";
// Explicit operator setup for existing routes. This module never provisions resources.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {parse}=require('smol-toml');
const {readOperatorFile}=require('./pipeline-operator-config.cjs');
const id=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const bindingName=device=>`DEVICE_VPC_${device.toUpperCase().replace(/-/g,'_')}`;
const need=(value)=>{if(!value)throw Error('Private device deployment setup is missing or invalid; configure existing enrolled devices before publication');};
const closed=(value,keys)=>need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)));
function readSetup(env=process.env){
 const file=env.AGLIT_PUBLIC_API_ROUTING_CONFIG||path.join(os.homedir(),'.aglit-ai/deployment/public-api/routing.json');
 need(path.isAbsolute(file));const bytes=readOperatorFile(file,{bound:true,optional:false});const value=JSON.parse(bytes);closed(value,['version','workers']);need(value.version===1&&value.workers&&typeof value.workers==='object'&&!Array.isArray(value.workers));
 return {file,bytes,value};
}
function validateRouting(value,name){
 const keys=['ports','bindings','sites','routes'];
 // Accept the retired selector in existing operator files. It no longer changes routing.
 if(name==='wrangler.toml'&&value&&Object.hasOwn(value,'hostedRelayDeviceId'))keys.push('hostedRelayDeviceId');
 if(name==='wrangler.toml'&&value&&Object.hasOwn(value,'relayDeviceIds'))keys.push('relayDeviceIds');
 if(name==='wrangler.toml'&&value&&Object.hasOwn(value,'relayByDefault'))keys.push('relayByDefault');
 closed(value,keys);
 if(keys.includes('relayByDefault'))need(typeof value.relayByDefault==='boolean');
 need(value.ports&&typeof value.ports==='object'&&!Array.isArray(value.ports)&&Array.isArray(value.bindings)&&Array.isArray(value.sites)&&Array.isArray(value.routes));
 const relayIds=value.relayDeviceIds ?? [];
 need(Array.isArray(relayIds)&&relayIds.length<=32&&relayIds.every(device=>typeof device==='string'&&id.test(device))&&new Set(relayIds).size===relayIds.length);
 const ids=Object.keys(value.ports);
 need(ids.length<=256&&value.bindings.length===ids.length&&value.sites.length<=64&&value.routes.length<=64);
 const names=new Set();for(const entry of value.bindings){closed(entry,['binding','tunnel_id']);need(typeof entry.binding==='string'&&!names.has(entry.binding)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(entry.tunnel_id));names.add(entry.binding);}
 for(const device of ids)need(id.test(device)&&names.has(bindingName(device))&&Number.isInteger(value.ports[device])&&value.ports[device]>=1&&value.ports[device]<=65535);
 const hosts=new Set();for(const site of value.sites){closed(site,['name','displayName','description','deviceId','port']);need(id.test(site.name)&&id.test(site.deviceId)&&ids.includes(site.deviceId)&&typeof site.displayName==='string'&&site.displayName.trim()&&site.displayName.length<=120&&typeof site.description==='string'&&site.description.trim()&&site.description.length<=500&&Number.isInteger(site.port)&&site.port>=1024&&site.port<=65535);const host=`${site.name}.${site.deviceId}.sites.aglit.ai`;need(!hosts.has(host));hosts.add(host);}
 const routes=new Set();for(const route of value.routes){closed(route,['pattern','custom_domain']);need(route.custom_domain===true&&hosts.has(route.pattern)&&!routes.has(route.pattern));routes.add(route.pattern);}
 return value;
}
function deploymentConfiguration(name,sourceBytes,packageRoot,env=process.env){
 const config=parse(sourceBytes.toString('utf8'));
 // Workers without private device transport have no device setup dependency.
 if(config.vars?.AGLIT_DEVICE_TRANSPORT!=='private')return null;
 const setup=readSetup(env),routing=validateRouting(setup.value.workers[name],name);
 const main=validateRouting(setup.value.workers['wrangler.toml'],'wrangler.toml');
 const relayDeviceIds=main.relayDeviceIds ?? [];
 // Every Worker must make the same choice even if it only binds a subset of tunnels.
 const relayFallback=main.relayByDefault ? {tunnelDeviceIds:[...new Set(Object.entries(setup.value.workers)
  .flatMap(([worker, entry])=>Object.keys(validateRouting(entry,worker).ports)))].sort()} : undefined;
 need(!(config.vpc_networks||[]).some(v=>v.binding?.startsWith('DEVICE_VPC_'))&&!config.vars.AGLIT_PRIVATE_DEVICE_PORTS&&!Object.hasOwn(config.vars,'AGLIT_PRIVATE_DEVICE_ROUTES'));
 config.vars={...config.vars,AGLIT_PRIVATE_DEVICE_ROUTES:{ports:routing.ports,relayDeviceIds,...(relayFallback?{relayFallback}:{})},AGLIT_HOSTED_SITES:routing.sites};
 if(relayDeviceIds.length||relayFallback){
  const bindings=config.durable_objects?.bindings ?? [];
  need(!bindings.some(binding=>binding.name==='AGLIT_HOSTED_RELAY'));
  const relay={name:'AGLIT_HOSTED_RELAY',class_name:'HostedRelayState',
   ...(name==='wrangler.toml'?{}:{script_name:'aglit-public-api'})};
  config.durable_objects={...config.durable_objects,bindings:[...bindings,relay]};
 }
 config.vpc_networks=[...(config.vpc_networks||[]),...routing.bindings];config.routes=[...(config.routes||[]),...routing.routes];
 for(const key of ['main','tsconfig'])if(config[key])config[key]=path.resolve(packageRoot,config[key]);
 if(config.assets?.directory)config.assets.directory=path.resolve(packageRoot,config.assets.directory);
 if(config.build)config.build.cwd=path.resolve(packageRoot,config.build.cwd||'.');
 const bytes=Buffer.from(JSON.stringify(config,null,2)+'\n'),sha256=crypto.createHash('sha256').update(bytes).digest('hex');
 const directory=path.join(os.homedir(),'.aglit-ai/deployment/public-api/prepared',sha256);fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const file=path.join(directory,name.replace(/\.toml$/,'.json'));
 try{fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});}catch(error){if(error.code!=='EEXIST')throw error;}
 need(readOperatorFile(file,{bound:true,optional:false}).equals(bytes));
 return {file,sha256,setupSha256:crypto.createHash('sha256').update(setup.bytes).digest('hex')};
}
module.exports={readSetup,validateRouting,deploymentConfiguration};
