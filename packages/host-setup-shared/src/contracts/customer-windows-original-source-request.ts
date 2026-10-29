export const customerWindowsSourceRequestUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
/** Syntax is checked before touching a drive, including mapped/network drives. */
export const customerWindowsSourceLocalPath = (v: unknown): v is string => typeof v === 'string' &&
  v.length >= 4 && v.length <= 1024 && /^[A-Za-z]:\\/.test(v) && !/[\x00-\x1f\x7f<>"|?*/]/.test(v) &&
  !v.slice(2).includes(':') && v.slice(3).split('\\').every(p => p && p !== '.' && p !== '..' &&
    !/[. ]$/.test(p) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
type Host = Readonly<{pid:number;createdAt:string}>;
export type CustomerWindowsRuntimeReload = Readonly<{requestId:string;archivePath:string;archiveSha256:string;sourceCommit:string}>;
export type CustomerWindowsRuntimeReloadResult = Readonly<{generationId:string;sourceCommit:string;supervisorPid:number;incomingArchiveRetained:boolean}>;
type Base = Readonly<{kind:'aglit-windows-original-source-request-v1';requestId:string;host:Host}>;
export type CustomerWindowsOriginalSourceRequest = Base & (
  Readonly<{action:'start';sourceRoot:string;sourceCommit:string}> | Readonly<{action:'stop';leaseId:string}> |
  Readonly<{action:'reload-runtime'}> & CustomerWindowsRuntimeReload);
const closed = (v: unknown, keys: string): v is Record<string,unknown> => !!v && typeof v === 'object' &&
  !Array.isArray(v) && Object.keys(v).sort().join(',') === keys;
export function parseCustomerWindowsOriginalSourceRequest(v: unknown): CustomerWindowsOriginalSourceRequest {
  if (!closed(v,'action,host,kind,requestId,sourceCommit,sourceRoot') && !closed(v,'action,host,kind,leaseId,requestId') &&
      !closed(v,'action,archivePath,archiveSha256,host,kind,requestId,sourceCommit'))
    throw Error('Closed original source request required');
  if (v.kind !== 'aglit-windows-original-source-request-v1' || !customerWindowsSourceRequestUuid(v.requestId) ||
      !closed(v.host,'createdAt,pid') || !Number.isInteger(v.host.pid) || (v.host.pid as number) < 1 ||
      (v.host.pid as number) > 0xffffffff || typeof v.host.createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,7}Z$/.test(v.host.createdAt) || !Number.isFinite(Date.parse(v.host.createdAt)))
    throw Error('Bound original source request required');
  if (v.action === 'start' && closed(v,'action,host,kind,requestId,sourceCommit,sourceRoot') &&
      customerWindowsSourceLocalPath(v.sourceRoot) && typeof v.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(v.sourceCommit) ||
      v.action === 'stop' && closed(v,'action,host,kind,leaseId,requestId') && customerWindowsSourceRequestUuid(v.leaseId) ||
      v.action === 'reload-runtime' && closed(v,'action,archivePath,archiveSha256,host,kind,requestId,sourceCommit') &&
      customerWindowsSourceLocalPath(v.archivePath) && typeof v.archiveSha256 === 'string' && /^[a-f0-9]{64}$/.test(v.archiveSha256) &&
      typeof v.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(v.sourceCommit))
    return v as CustomerWindowsOriginalSourceRequest;
  throw Error('Original source request action required');
}

/** Private native diagnostic only; no paths, content or credentials. */
export type CustomerWindowsOriginalSourceStage = 'lease' | 'checkout' | 'node' | 'producer' | 'renderer' | 'navigation' | 'observation' | 'stop' | 'runtime';
export type CustomerWindowsOriginalSourceFailure = Readonly<{kind:'aglit-windows-original-source-failure-v1';requestId:string;stage:CustomerWindowsOriginalSourceStage;reason:string}>;
