'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { parse } = require('smol-toml');
const { openOrangeTools } = require('./open-orange-tools.cjs');
const { startEngine } = require('../../packages/cli/src/server-engine.cjs');

function workerConfig(source, vars) {
  const config = parse(fs.readFileSync(source, 'utf8'));
  const absolute = value => path.resolve(path.dirname(source), value);
  config.main = absolute(config.main);
  if (config.tsconfig) config.tsconfig = absolute(config.tsconfig);
  if (config.assets?.directory) config.assets.directory = absolute(config.assets.directory);
  for (const [key, value] of Object.entries(config.alias || {})) {
    if (value.startsWith('.')) config.alias[key] = absolute(value);
  }
  for (const database of config.d1_databases || []) {
    if (database.migrations_dir) database.migrations_dir = absolute(database.migrations_dir);
  }
  delete config.build; // The dev supervisor prepares assets before launch.
  config.vars = { ...config.vars, ...vars };
  return config;
}

async function localWorkers({ packageRoot, configs, vars, squadEntries }) {
  const tools = openOrangeTools();
  const id = crypto.createHash('sha256').update(fs.realpathSync(packageRoot)).digest('hex').slice(0,16);
  const base = path.join(os.homedir(), '.aglit-ai/development/local-worker-profiles', id);
  fs.mkdirSync(base, {recursive:true, mode:0o700});
  const legacy = path.join(packageRoot,'.wrangler','state','dev','v3');
  if (fs.existsSync(legacy) && !fs.existsSync(path.join(base,'engine','dev-import.json'))) {
    throw Error('Migrate the existing local Worker profile to OpenOrange before startup.');
  }
  const engine = await startEngine({directory:path.join(base,'engine'),engineBinary:tools.engine});
  const environment = { HOME:base, PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,
    RIVET_ENDPOINT:engine.localEndpoint, RIVET_TOKEN:fs.readFileSync(engine.tokenFile,'utf8').trim(),
    RIVET_NAMESPACE:'default', RIVET_POOL:'default', DO_NOT_TRACK:'1' };
  const directory = fs.mkdtempSync(path.join(base,'workers-'));
  async function close() {
    try { await engine?.stop(); } finally { fs.rmSync(directory,{recursive:true,force:true}); }
  }
  try {
    const paths = new Map();
    for (const [key, source] of Object.entries(configs)) {
      const notificationKeys = ['ENVIRONMENT','DOMAIN_NAME','REMOTE_DEMO_DOMAIN_ROOT','DEV_SUBDOMAIN_PROXY_PORT',
        'AGLIT_DEVICE_API_ORIGIN','AGLIT_DEVICE_TRANSPORT','AGLIT_APP_ORIGIN','AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',
        'AGLIT_TAILSCALE_DOMAIN','AGLIT_TAILSCALE_ORIGINS'];
      const bindings = key === 'notification' ? Object.fromEntries(notificationKeys.filter(k => k in vars).map(k => [k,vars[k]])) : vars;
      const cfg = workerConfig(source,bindings);
      const file = path.join(directory,key+'.json');
      fs.writeFileSync(file,JSON.stringify(cfg),{mode:0o600});
      paths.set(key,file);
    }
    if (squadEntries?.length) {
      const seed = workerConfig(configs['subdomain-proxy'],{});
      const token = crypto.randomBytes(32).toString('hex');
      const file = path.join(directory,'squad.json');
      fs.writeFileSync(file,JSON.stringify({name:seed.name,main:'squad.mjs',no_bundle:true,
        compatibility_date:seed.compatibility_date,kv_namespaces:seed.kv_namespaces,
        vars:{TOKEN:token,ENTRIES:squadEntries}}),{mode:0o600});
      fs.writeFileSync(path.join(directory,'squad.mjs'),`export default {async fetch(request,env){
        if(request.method!=='POST'||request.headers.get('authorization')!=='Bearer '+env.TOKEN)return new Response(null,{status:403});
        for(const {key,value} of env.ENTRIES)await env.SUBDOMAIN_REGISTRY.put(key,value);
        return new Response(null,{status:204});}}`);
      const child = spawn(process.execPath,[tools.cli,'serve','-c',file,'--ip','127.0.0.1','--port','0'],{env:environment,stdio:['ignore','pipe','inherit']});
      const closed = once(child,'close');
      const lines = createInterface({input:child.stdout});
      try {
        const address = new Promise(resolve=>lines.on('line',line=>{
          const match=/^orange serve listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(line);
          if(match)resolve(match[1]);
        }));
        const url = await Promise.race([address,closed.then(()=>null),delay(30000,null,{ref:false})]);
        if (!url || !(await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)})).ok) throw Error('OpenOrange local squad registration failed');
      } finally { lines.close(); if(child.exitCode===null && !child.signalCode)child.kill(); await closed; }
    }
    return { close, start(name,host,port) {
      const ordered = [paths.get(name), ...[...paths.values()].filter(file=>file!==paths.get(name))];
      return spawn(process.execPath,[tools.cli,'serve',...ordered.flatMap(file=>['-c',file]),'--ip',host,'--port',String(port)],
        {cwd:packageRoot,env:environment,stdio:['ignore','pipe','pipe']});
    }};
  } catch (error) { await close(); throw error; }
}
module.exports = {localWorkers, workerConfig};
