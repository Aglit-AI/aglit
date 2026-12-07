"use strict";
// Explicit operator setup for existing routes. This module never provisions resources.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {parse}=require('smol-toml');
const {readOperatorFile}=require('./pipeline-operator-config.cjs');
const id=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const need=(value)=>{if(!value)throw Error('Private device deployment setup is missing or invalid; configure existing enrolled devices before publication');};
const closed=(value,keys)=>need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)));
function readSetup(env=process.env){
 const file=env.AGLIT_PUBLIC_API_ROUTING_CONFIG||path.join(os.homedir(),'.aglit-ai/deployment/public-api/routing.json');
 need(path.isAbsolute(file));const bytes=readOperatorFile(file,{bound:true,optional:false});const value=JSON.parse(bytes);closed(value,['version','workers']);need(value.version===1&&value.workers&&typeof value.workers==='object'&&!Array.isArray(value.workers));
 return {file,bytes,value};
}
function validateRouting(value,name){
 // Devices connect through the shared relay. Per-device tunnel keys from older
 // operator files are accepted and ignored; only hosted sites and routes remain.
 const retired=['ports','bindings','hostedRelayDeviceId','relayDeviceIds','relayByDefault'];
 const keys=['sites','routes',...retired.filter(key=>value&&Object.hasOwn(value,key))];
 closed(value,keys);
 need(Array.isArray(value.sites)&&Array.isArray(value.routes)&&value.sites.length<=64&&value.routes.length<=64);
 const hosts=new Set();for(const site of value.sites){closed(site,['name','displayName','description','deviceId','port']);need(id.test(site.name)&&id.test(site.deviceId)&&typeof site.displayName==='string'&&site.displayName.trim()&&site.displayName.length<=120&&typeof site.description==='string'&&site.description.trim()&&site.description.length<=500&&Number.isInteger(site.port)&&site.port>=1024&&site.port<=65535);const host=`${site.name}.${site.deviceId}.sites.aglit.ai`;need(!hosts.has(host));hosts.add(host);}
 const routes=new Set();for(const route of value.routes){closed(route,['pattern','custom_domain']);need(route.custom_domain===true&&hosts.has(route.pattern)&&!routes.has(route.pattern));routes.add(route.pattern);}
 return value;
}
function deploymentConfiguration(name,sourceBytes,packageRoot,env=process.env){
 const config=parse(sourceBytes.toString('utf8'));
 // Workers without private device transport have no device setup dependency.
 if(config.vars?.AGLIT_DEVICE_TRANSPORT!=='private')return null;
 const setup=readSetup(env),routing=validateRouting(setup.value.workers[name],name);
 need(!(config.vpc_networks||[]).some(v=>v.binding?.startsWith('DEVICE_VPC_'))&&!config.vars.AGLIT_PRIVATE_DEVICE_PORTS&&!Object.hasOwn(config.vars,'AGLIT_PRIVATE_DEVICE_ROUTES'));
 config.vars={...config.vars,AGLIT_HOSTED_SITES:routing.sites};
 // Every device reaches these Workers through the one shared relay.
 const bindings=config.durable_objects?.bindings ?? [];
 need(!bindings.some(binding=>binding.name==='AGLIT_HOSTED_RELAY'));
 const relay={name:'AGLIT_HOSTED_RELAY',class_name:'HostedRelayState',
  ...(name==='wrangler.toml'?{}:{script_name:'aglit-public-api'})};
 config.durable_objects={...config.durable_objects,bindings:[...bindings,relay]};
 config.routes=[...(config.routes||[]),...routing.routes];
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
