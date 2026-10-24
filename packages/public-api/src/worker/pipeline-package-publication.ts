import type { DurableObjectStorage } from '@cloudflare/workers-types';
import { timingSafeEqual } from 'node:crypto';
import { parsePackagePublicationRequest, type PackagePublicationRequest, type PackagePublicationResponse } from '../../../../scripts/deploy/package-publication.cjs';

type Row={package_name:string;channel:string;binding:string;nonce_sha256:string;scope:string;state:'active'|'held'|'closed';expires_at:number;authorized_at:number|null;settlement:string|null};
const ttl=90_000;
const conflict=(error:string)=>Response.json({error},{status:409});
export function installPackagePublicationStorage(storage:DurableObjectStorage):void{
 storage.sql.exec(`CREATE TABLE IF NOT EXISTS package_publication_owners (
  package_name TEXT NOT NULL, channel TEXT NOT NULL, binding TEXT NOT NULL,
  nonce_sha256 TEXT NOT NULL, scope TEXT NOT NULL, state TEXT NOT NULL,
  expires_at INTEGER NOT NULL, authorized_at INTEGER, settlement TEXT,
  PRIMARY KEY(package_name,channel));
 CREATE TABLE IF NOT EXISTS package_publication_events (
  id INTEGER PRIMARY KEY, package_name TEXT NOT NULL, channel TEXT NOT NULL,
  operation_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL, data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS package_publication_events_scope ON package_publication_events(package_name,channel,id);`);
}
/** The authenticated native runner coordinates public writes only. It must
 * independently admit its native artifact, GitHub credential, source and gates.
 * A timed-out owner is retained; elapsed time never grants a successor access. */
export async function coordinatePackagePublication(storage:DurableObjectStorage,scope:string,raw:unknown):Promise<Response>{
 if(scope!=='runner'&&scope!=='build-runner'&&scope!=='mac-package-publisher')return Response.json({error:'Native runner authentication required'},{status:401});
 let request:Readonly<PackagePublicationRequest>;
 try{request=parsePackagePublicationRequest(raw);}catch{return Response.json({error:'Invalid package publication request'},{status:400});}
 if(scope==='mac-package-publisher'&&request.binding.platform!=='mac')return Response.json({error:'Mac publication scope required'},{status:403});
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(request.ownerNonce)));
 const nonce=Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('');
 const b=request.binding,binding=JSON.stringify(b),now=Date.now();
 // The central coordinator can run while the original device job service is
 // disconnected. Its own two tables never require legacy engine initialization.
 installPackagePublicationStorage(storage);
 return storage.transactionSync(()=>{
  let row=[...storage.sql.exec<Row>('SELECT * FROM package_publication_owners WHERE package_name=? AND channel=?',b.packageName,b.channel)][0];
  const event=(name:string,data:unknown,operationId=b.operationId)=>storage.sql.exec('INSERT INTO package_publication_events(package_name,channel,operation_id,at,event,data) VALUES (?,?,?,?,?,?)',b.packageName,b.channel,operationId,now,name,JSON.stringify(data));
  const response=()=>Response.json({version:1,state:row!.state,binding:JSON.parse(row!.binding),expiresAt:row!.expires_at,authorized:row!.authorized_at!==null} satisfies PackagePublicationResponse);
  const save=()=>storage.sql.exec('UPDATE package_publication_owners SET state=?,expires_at=?,authorized_at=?,settlement=? WHERE package_name=? AND channel=?',row!.state,row!.expires_at,row!.authorized_at,row!.settlement,b.packageName,b.channel);
  // Inspection requires the original full binding, native role and nonce. It
  // never claims an absent row, expires a live row, renews a lease or emits an
  // event, including when the recorded expiry has elapsed.
  if(request.action==='package-publication-inspect'){
   if(!row)return Response.json({error:'Native publication not recorded'},{status:404});
   const original=row.binding===binding&&row.nonce_sha256.length===nonce.length&&timingSafeEqual(new TextEncoder().encode(row.nonce_sha256),new TextEncoder().encode(nonce))&&row.scope===scope;
   return original?response():conflict('Original native publication ownership required');
  }
  if(row?.state==='active'&&row.expires_at<=now){row.state='held';save();const previous=JSON.parse(row.binding);event('expired-owner-held',{binding:previous},previous.operationId);}
  const owns=row&&row.binding===binding&&row.nonce_sha256.length===nonce.length&&timingSafeEqual(new TextEncoder().encode(row.nonce_sha256),new TextEncoder().encode(nonce))&&row.scope===scope;
  if(request.action==='package-publication-claim'){
   if(owns)return response();
   if(row&&row.state!=='closed')return conflict('Another native publication retains this package and channel');
   row={package_name:b.packageName,channel:b.channel,binding,nonce_sha256:nonce,scope,state:'active',expires_at:now+ttl,authorized_at:null,settlement:null};
   storage.sql.exec('INSERT INTO package_publication_owners VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(package_name,channel) DO UPDATE SET binding=excluded.binding,nonce_sha256=excluded.nonce_sha256,scope=excluded.scope,state=excluded.state,expires_at=excluded.expires_at,authorized_at=NULL,settlement=NULL',b.packageName,b.channel,binding,nonce,scope,'active',row.expires_at,null,null);
   event('claimed',{binding:b,scope});return response();
  }
  if(!owns)return conflict('Original native publication ownership required');
  if(request.action==='package-publication-heartbeat'){
   if(row!.state==='active'){row!.expires_at=now+ttl;save();}return response();
  }
  if(request.action==='package-publication-authorize'){
   if(row!.state!=='active')return conflict('Native publication is held; preserve its original outcome');
   if(row!.authorized_at===null){row!.authorized_at=now;save();event('write-authorized',{binding:b});}return response();
  }
  const s=request.settlement!;
  const settlement=JSON.stringify(s);
  if(row!.state==='closed')return row!.settlement===settlement?response():conflict('Original native publication settlement changed');
  if(s.outcome==='verified'&&row!.authorized_at===null||s.outcome==='no-write'&&row!.authorized_at!==null)return conflict('Native publication write admission and settlement disagree');
  if(s.outcome==='abandoned-unpublished'&&(scope!=='runner'&&scope!=='build-runner'||row!.state!=='held'||row!.authorized_at===null))return conflict('Original held Windows publication required');
  if(s.outcome==='abandoned-incomplete-draft'&&(row!.state!=='held'||row!.authorized_at===null))return conflict('Original held draft publication required');
  row!.state=s.outcome==='uncertain'?'held':'closed';row!.settlement=settlement;save();event('settled',{binding:b,settlement:s});return response();
 });
}
