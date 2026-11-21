#!/usr/bin/env node
'use strict';
// Recovers names only by verifying the original Miniflare idFromName result.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite'),{createRequire}=require('node:module'),{parseArgs}=require('node:util'),{randomBytes,createHash}=require('node:crypto');
const {deserialize}=require('node:v8');
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{snapshot:{type:'string'},'out-file':{type:'string',default:'identities-passkeys.json'}}});
 if(!/^identities-passkeys(?:-[a-z0-9]{1,32})?\.json$/.test(values['out-file']))throw Error('private_identity_output_required');
 const state=path.join(os.homedir(),'.aglit-ai/staging'),root=path.join(state,'migration-efto127'),snapshot=values.snapshot;
 if(!snapshot||path.dirname(snapshot)!==root)throw Error('private_snapshot_required');for(const p of [root,snapshot]){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p)throw Error('private_snapshot_required');}
 const report=JSON.parse(fs.readFileSync(path.join(snapshot,'qualification.json'),'utf8')),objects=[],tokens=new Set(['account-teams:v1']),teams=new Set();
 if(report.purpose!=='durable-object-qualification'||report.objectsExported>100)throw Error('qualified_snapshot_required');
 const add=text=>{for(const match of String(text).matchAll(/[A-Za-z0-9][A-Za-z0-9_.:@+-]{5,199}/g)){if(tokens.size>50000)throw Error('candidate_limit');tokens.add(match[0]);}};
 for(let i=0;i<report.objectsExported;i++){
  const meta=JSON.parse(fs.readFileSync(path.join(snapshot,'exports',i+'.json'),'utf8'));if(!/^[a-f0-9]{64}$/.test(meta.id)||!/^[_A-Za-z$][_A-Za-z0-9$]*$/.test(meta.binding)||!/^[_A-Za-z$][_A-Za-z0-9$]*$/.test(meta.className))throw Error('snapshot_identity_required');objects.push(meta);
  for(const line of fs.readFileSync(path.join(snapshot,'exports',i+'.ndjson'),'utf8').trimEnd().split('\n'))for(const sql of JSON.parse(line).statements)add(sql);
  const db=new DatabaseSync(path.join(snapshot,'do','aglit-enterprise-server-'+meta.className,meta.id+'.sqlite'),{readOnly:true});
  try{
   if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='account_teams'").get())for(const row of db.prepare('SELECT definition FROM account_teams LIMIT 10001').all()){const team=JSON.parse(row.definition);if(typeof team.companyId==='string'&&typeof team.teamId==='string')teams.add('team-access:v1:'+team.companyId+':'+team.teamId);}
   // A team's persisted storage policy retains its own identity even when the
   // account directory no longer lists it. Never trust the decoded name until
   // the original Miniflare namespace reproduces the stored object ID below.
   if(meta.className==='TeamAccessState'&&db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='_cf_KV'").get()){
    const row=db.prepare("SELECT value FROM _cf_KV WHERE CAST(key AS TEXT)='policy' AND length(value)<=1048576 LIMIT 1").get();
    if(row){const policy=deserialize(Buffer.from(row.value));if(typeof policy?.companyId==='string'&&typeof policy?.teamId==='string'&&policy.companyId.length<=200&&policy.teamId.length<=200)teams.add('team-access:v1:'+policy.companyId+':'+policy.teamId);}
   }
  }finally{db.close();}
 }
 const candidates=new Set([...tokens,...teams]);for(const t of tokens)if(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t))candidates.add(createHash('sha256').update('aglit-passkeys:'+t.trim().toLowerCase()).digest('hex'));for(const t of tokens)for(const p of ['chat-stars:v1:','device-telemetry:v1:','mobile-subscription:v1:','microsoft-subscription-owner:v1:','site:v1:'])candidates.add(p+t);
 const slot=path.basename(fs.realpathSync(path.join(state,'current')));if(!['a','b'].includes(slot))throw Error('installed_slot_required');const load=createRequire(path.join(state,'server-install-'+slot,'package.json')),{Miniflare,Log,LogLevel}=load('miniflare');
 const bindings=Object.fromEntries(objects.map(o=>[o.binding,{className:o.className,useSQLite:true}])),classes=[...new Set(objects.map(o=>o.className))],token=randomBytes(32).toString('hex');
 const script=`import {DurableObject} from 'cloudflare:workers';\n${classes.map(c=>'export class '+c+' extends DurableObject {}').join('\n')}\nexport default {async fetch(req,env){if(req.headers.get('authorization')!=='Bearer '+env.PRIVATE_TOKEN)return new Response(null,{status:401});const {objects,candidates}=await req.json();const found=[];for(const o of objects){for(const name of candidates){if(env[o.binding].idFromName(name).toString()===o.id){found.push({...o,name});break;}}}return Response.json(found);}};`;
 let mf;try{mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,log:new Log(LogLevel.NONE),workers:[{name:'aglit-enterprise-server',modules:true,script,compatibilityDate:'2026-07-21',bindings:{PRIVATE_TOKEN:token},durableObjects:bindings}]});
  const url=String(await mf.ready),response=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({objects:objects.map(({id,binding,className,archived})=>({id,binding,className,archived})),candidates:[...candidates]}),signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('identity_resolution_failed');const matches=await response.json();
  const unresolved=objects.filter(o=>!matches.some(m=>m.id===o.id&&m.binding===o.binding));fs.writeFileSync(path.join(snapshot,values['out-file']),JSON.stringify({version:1,matches,unresolved:unresolved.map(({id,binding,className,archived})=>({id,binding,className,archived}))}),{flag:'wx',mode:0o600});console.log(JSON.stringify({objects:objects.length,verifiedNames:matches.length,unresolvedActive:unresolved.filter(o=>!o.archived).length,unresolvedArchived:unresolved.filter(o=>o.archived).length}));
 }finally{if(mf)await mf.dispose();}
}
if(require.main===module||process.argv[1]==='-')main().catch(error=>{console.error('Snapshot name qualification failed ('+(error.code||'identity_check_failed')+'). No names or values were emitted.');process.exitCode=1;});
module.exports={main};
