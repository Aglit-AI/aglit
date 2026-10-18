import {windowsDesktopDevice,windowsDesktopHost} from './pipeline-desktop-qualification';
type Target={deviceId:string;platform:string;host?:string};
type Cursor={created_at:number;job_id:string;device_id:string};
export function nativePlatformDeviceIds(platform:unknown,targets:readonly Target[]):string[]|undefined{
 if(platform===undefined)return undefined;
 if(platform!=='mac'&&platform!=='win')throw Error('Invalid native command platform');
 return targets.filter(t=>t.platform===platform&&targets.filter(other=>other.deviceId===t.deviceId).length===1).map(t=>t.deviceId);
}
export function nativeCommandDeviceIds(platform:unknown,nativeDeviceId:unknown,targets:readonly Target[]):string[]|undefined{
 if(platform!=='win'){if(nativeDeviceId!==undefined)throw Error('Native device scope is Windows-only');return nativePlatformDeviceIds(platform,targets);}
 const original=targets.filter(t=>t.deviceId===windowsDesktopDevice);
 if(nativeDeviceId!==windowsDesktopDevice||original.length!==1||original[0].platform!=='win'||original[0].host!==windowsDesktopHost)throw Error('Original native Windows command host required');
 return [windowsDesktopDevice];
}
/** Full baseline and host installation continue on the existing Mac delivery
 * owner. The original Limited Windows runner executes its existing guest SSH
 * authority only; it never claims another physical host or Hyper-V operation. */
export function nativeLocalWindowsCommandSupported(job:{action:string;buildMode?:string;deploymentTarget?:string}):boolean{
 return job.deploymentTarget!=='host-controller'&&(['sanity','rollback','maintenance'].includes(job.action)||['canary','promote'].includes(job.action)&&job.buildMode==='managed-runtime');
}
/** Each original-device index contributes at most four rows, then merge that
 * bounded set. Never filter a previously paginated cross-platform result. */
export function nativePendingQuery(kind:'guest'|'host',ids:readonly string[]|undefined,cursor:Cursor,direction:'after'|'through',limit:number):{sql:string;params:(number|string)[]}|null{
 if(!['guest','host'].includes(kind)||!['after','through'].includes(direction)||!Number.isSafeInteger(limit)||limit<1||limit>4)throw Error('Bounded native pending query required');
 const table=kind==='guest'?'feature_waiters':'host_feature_waiters',order='created_at,job_id,device_id',comparison=direction==='after'?'>':'<=';
 if(ids===undefined)return {sql:`SELECT w.created_at,w.job_id,w.device_id,jobs.data FROM ${table} w JOIN jobs ON jobs.id=w.job_id WHERE (w.created_at,w.job_id,w.device_id) ${comparison} (?,?,?) ORDER BY w.created_at,w.job_id,w.device_id LIMIT ?`,params:[cursor.created_at,cursor.job_id,cursor.device_id,limit]};
 if(ids.length>32||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9]{16}$/.test(id)))throw Error('Original native pending targets required');
 if(!ids.length)return null;
 // Share the cursor/limit bindings: at most 36 parameters for 32 devices,
 // beneath Durable Object SQLite's 100-parameter limit.
 const boundary='(SELECT created_at FROM bounds),(SELECT job_id FROM bounds),(SELECT device_id FROM bounds)',maximum='(SELECT maximum FROM bounds)';
 const selects=ids.map(()=>`SELECT * FROM (SELECT ${order} FROM ${table} WHERE device_id=? AND (created_at,job_id,device_id) ${comparison} (${boundary}) AND EXISTS (SELECT 1 FROM jobs WHERE jobs.id=${table}.job_id) ORDER BY ${order} LIMIT ${maximum})`);
 return {sql:`WITH bounds(created_at,job_id,device_id,maximum) AS (VALUES (?,?,?,?)) SELECT s.created_at,s.job_id,s.device_id,jobs.data FROM (${selects.join(' UNION ALL ')}) s JOIN jobs ON jobs.id=s.job_id ORDER BY s.created_at,s.job_id,s.device_id LIMIT ${maximum}`,params:[cursor.created_at,cursor.job_id,cursor.device_id,limit,...ids]};
}
