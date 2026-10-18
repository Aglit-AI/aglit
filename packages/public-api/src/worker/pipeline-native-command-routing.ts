type Target={deviceId:string;platform:string};
type Cursor={created_at:number;job_id:string;device_id:string};
export function nativePlatformDeviceIds(platform:unknown,targets:readonly Target[]):string[]|undefined{
 if(platform===undefined)return undefined;
 if(platform!=='mac'&&platform!=='win')throw Error('Invalid native command platform');
 return targets.filter(t=>t.platform===platform&&targets.filter(other=>other.deviceId===t.deviceId).length===1).map(t=>t.deviceId);
}
/** Each original-device index contributes at most four rows, then merge that
 * bounded set. Never filter a previously paginated cross-platform result. */
export function nativePendingQuery(kind:'guest'|'host',ids:readonly string[]|undefined,cursor:Cursor,direction:'after'|'through',limit:number):{sql:string;params:(number|string)[]}|null{
 if(!['guest','host'].includes(kind)||!['after','through'].includes(direction)||!Number.isSafeInteger(limit)||limit<1||limit>4)throw Error('Bounded native pending query required');
 const table=kind==='guest'?'feature_waiters':'host_feature_waiters',order='created_at,job_id,device_id',comparison=direction==='after'?'>':'<=';
 if(ids===undefined)return {sql:`SELECT w.created_at,w.job_id,w.device_id,jobs.data FROM ${table} w JOIN jobs ON jobs.id=w.job_id WHERE (w.created_at,w.job_id,w.device_id) ${comparison} (?,?,?) ORDER BY w.created_at,w.job_id,w.device_id LIMIT ?`,params:[cursor.created_at,cursor.job_id,cursor.device_id,limit]};
 if(ids.length>32||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9]{16}$/.test(id)))throw Error('Original native pending targets required');
 if(!ids.length)return null;
 const selects=ids.map(()=>`SELECT * FROM (SELECT ${order} FROM ${table} WHERE device_id=? AND (created_at,job_id,device_id) ${comparison} (?,?,?) ORDER BY ${order} LIMIT ?)`);
 return {sql:`SELECT s.created_at,s.job_id,s.device_id,jobs.data FROM (${selects.join(' UNION ALL ')}) s JOIN jobs ON jobs.id=s.job_id ORDER BY s.created_at,s.job_id,s.device_id LIMIT ?`,params:[...ids.flatMap(id=>[id,cursor.created_at,cursor.job_id,cursor.device_id,limit]),limit]};
}
