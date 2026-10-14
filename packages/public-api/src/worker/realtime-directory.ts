import type { DurableObjectState } from '@cloudflare/workers-types';
import type { CloudflareRealtimeScope, CloudflareRealtimeSessionRecord, CloudflareRealtimeSourceScope } from './cloudflare-realtime-sfu';
import type { RealtimeSessionStateEnv } from './realtime-session-state';
const DAY = 86_400_000;
const stream = (scope: CloudflareRealtimeSourceScope) => scope.streamId || 'display-1';
const migrationKey = (scope: CloudflareRealtimeScope, source: boolean) =>
  JSON.stringify(source ? ['source', stream(scope)] : ['scope', stream(scope), scope.chatSessionId || '', scope.agentId || '']);
/** Private per-device directory; membership/authorization remain in consolidated middleware. */
export async function handleRealtimeDirectory(ctx: DurableObjectState, request: Request): Promise<Response> {
  if(request.method!=='POST')return new Response('Method not allowed',{status:405});
  const raw=await request.text();if(raw.length>128000)return new Response('Directory input too large',{status:413});
  let parsed: unknown;try{parsed=JSON.parse(raw);}catch{return new Response('Invalid directory input',{status:400});}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return new Response('Invalid directory operation',{status:400});
  const body = parsed as { action: string; scope: CloudflareRealtimeScope; source?: boolean; records?: CloudflareRealtimeSessionRecord[]; sessionId?: string };
  const allowed = body.action === 'read' ? ['action','scope','source'] : body.action === 'close' ? ['action','scope','sessionId'] : ['action','scope','source','records'];
  if (!body || typeof body !== 'object' || Object.keys(body).some(key => !allowed.includes(key)) ||
      !['read','upsert','import','close'].includes(body.action) || !body.scope || typeof body.scope!=='object' || Array.isArray(body.scope) ||
      typeof body.scope.deviceId!=='string' || !body.scope.deviceId || Object.values(body.scope).some(value=>typeof value!=='string'||value.length>256) ||
      Object.keys(body.scope).some(key => !['deviceId','streamId','chatSessionId','agentId'].includes(key)) ||
      body.source !== undefined && typeof body.source !== 'boolean') return new Response('Invalid directory operation', { status:400 });
  if((body.action==='upsert'||body.action==='import') && (!Array.isArray(body.records)||body.records.length>32||body.records.some(record=>
      !record?.realtimeSessionId||record.deviceId!==body.scope.deviceId||stream(record)!==stream(body.scope)||
      !['publisher','viewer'].includes(record.participantRole)||!record.chatSessionId||!record.agentId||!Number.isFinite(Date.parse(record.createdAt))||
      record.stateRevision!==undefined&&(!Number.isSafeInteger(record.stateRevision)||record.stateRevision<0))))return new Response('Invalid directory records',{status:400});
  if(body.action==='close'&&(typeof body.sessionId!=='string'||!body.sessionId))return new Response('Invalid session',{status:400});
  const now=Date.now();
  ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS realtime_directory (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, stream_id TEXT NOT NULL, chat_id TEXT NOT NULL, agent_id TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL, revision INTEGER NOT NULL, closed INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS realtime_directory_scope ON realtime_directory(stream_id, chat_id, agent_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS realtime_directory_source ON realtime_directory(stream_id, role, created_at DESC);
    CREATE INDEX IF NOT EXISTS realtime_directory_expiry ON realtime_directory(expires_at);
    CREATE TABLE IF NOT EXISTS realtime_directory_imports (scope_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS realtime_directory_compatibility (id INTEGER PRIMARY KEY CHECK(id=1), legacy_until INTEGER NOT NULL);`);
  // A bounded two-minute overlap admits provider responses from the preceding Worker generation.
  ctx.storage.sql.exec('INSERT OR IGNORE INTO realtime_directory_compatibility VALUES (1,?)',now+120000);
  const legacyUntil=[...ctx.storage.sql.exec<{legacy_until:number}>('SELECT legacy_until FROM realtime_directory_compatibility WHERE id=1')][0]!.legacy_until;
  ctx.storage.sql.exec('DELETE FROM realtime_directory WHERE expires_at <= ?',now);
  ctx.storage.sql.exec('DELETE FROM realtime_directory_imports WHERE expires_at <= ?',now);
  if(body.action==='close'){
    if(typeof body.sessionId!=='string'||!body.sessionId)return new Response('Invalid session', {status:400});
    ctx.storage.sql.exec(`INSERT INTO realtime_directory VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET closed=1, expires_at=excluded.expires_at, data='null'`,body.sessionId,body.scope.deviceId,stream(body.scope),'','','', '',now+2*DAY,0,1,'null');
  }else if(body.action==='upsert'||body.action==='import'){
    ctx.storage.transactionSync(()=>{
      for(const record of body.records!)ctx.storage.sql.exec(`INSERT INTO realtime_directory VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, revision=excluded.revision, expires_at=excluded.expires_at
        WHERE realtime_directory.closed=0 AND excluded.revision>=realtime_directory.revision`,record.realtimeSessionId,record.deviceId,stream(record),record.chatSessionId,record.agentId,record.participantRole,record.createdAt,now+DAY,record.stateRevision??0,0,JSON.stringify(record));
      if(body.action==='import')ctx.storage.sql.exec('INSERT INTO realtime_directory_imports VALUES (?,?) ON CONFLICT(scope_key) DO UPDATE SET expires_at=excluded.expires_at',migrationKey(body.scope,Boolean(body.source)),now+2*DAY);
    });
  }
  if(body.action!=='read'){
    const alarm=await ctx.storage.getAlarm();if(alarm===null||alarm>now+DAY)await ctx.storage.setAlarm(now+DAY);
    return new Response(null,{status:204});
  }
  const initialized=now>=legacyUntil&&Boolean([...ctx.storage.sql.exec('SELECT scope_key FROM realtime_directory_imports WHERE scope_key=?',migrationKey(body.scope,Boolean(body.source)))].length);
  const filters=['device_id=?','stream_id=?','closed=0','expires_at>?'];const args:Array<string|number>=[body.scope.deviceId,stream(body.scope),now];
  if(body.source){filters.push("role='publisher'");}else{
    if(body.scope.chatSessionId){filters.push('chat_id=?');args.push(body.scope.chatSessionId);}
    if(body.scope.agentId){filters.push('agent_id=?');args.push(body.scope.agentId);}
  }
  const records=[...ctx.storage.sql.exec<{data:string}>(`SELECT data FROM realtime_directory WHERE ${filters.join(' AND ')} ORDER BY created_at DESC LIMIT 32`,...args)].map(row=>JSON.parse(row.data));
  return Response.json({initialized,records});
}
export async function requestRealtimeDirectory(env: RealtimeSessionStateEnv, scope: CloudflareRealtimeScope,
  operation: {action:'read';source?:boolean}|{action:'upsert'|'import';source?:boolean;records:CloudflareRealtimeSessionRecord[]}|{action:'close';sessionId:string}
): Promise<{initialized:boolean;records:CloudflareRealtimeSessionRecord[]}|null> {
  if(!env.REALTIME_SESSION_STATE)return null;
  const response=await env.REALTIME_SESSION_STATE.get(env.REALTIME_SESSION_STATE.idFromName('realtime-directory:v1:'+scope.deviceId))
    .fetch('https://realtime-session.internal/directory',{method:'POST',body:JSON.stringify({scope,...operation}),signal:AbortSignal.timeout(5000) as never});
  if(!response.ok)throw Error('Realtime directory storage failed ('+response.status+')');
  if(response.status===204)return null;
  const result=await response.json() as {initialized:boolean;records:CloudflareRealtimeSessionRecord[]};
  const source='source' in operation && operation.source;
  if(typeof result.initialized!=='boolean'||!Array.isArray(result.records)||result.records.length>32||result.records.some(record=>record.deviceId!==scope.deviceId||stream(record)!==stream(scope)||
      source && record.participantRole!=='publisher'||!source&&(scope.chatSessionId&&record.chatSessionId!==scope.chatSessionId||scope.agentId&&record.agentId!==scope.agentId)))throw Error('Mismatched realtime directory response');
  return result;
}

export async function pruneRealtimeDirectory(ctx:DurableObjectState):Promise<void>{
  const now=Date.now();
  ctx.storage.sql.exec('DELETE FROM realtime_directory WHERE expires_at<=?',now);
  ctx.storage.sql.exec('DELETE FROM realtime_directory_imports WHERE expires_at<=?',now);
  const next=[...ctx.storage.sql.exec<{expires_at:number}>('SELECT MIN(expires_at) AS expires_at FROM (SELECT expires_at FROM realtime_directory UNION ALL SELECT expires_at FROM realtime_directory_imports)')][0]?.expires_at;
  if(next)await ctx.storage.setAlarm(next);else await ctx.storage.deleteAll();
}
