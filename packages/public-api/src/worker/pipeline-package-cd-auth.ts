import type { Context, Next } from 'hono';
import { packageCdRunner, parsePackageCdRunnerReport } from '../../../pipeline-app/src/package-cd-report.cjs';

export const packageCdRunnerPrefix = '/api/pipeline/package-cd/runners/';
/** Installed only in the consolidated pre-dispatch boundary, before all handlers/fallbacks. */
export async function authorizePackageCdRunner(c: Context, _next: Next) {
  // Explicit metadata-free retirement response. No credential lookup, accepted
  // principal, storage access or forwarding survives on the old report ingress.
  const url = new URL(c.req.url), root = packageCdRunnerPrefix + packageCdRunner.id;
  if (!(c.req.method === 'POST' && [root + '/report', root + '/execution', root + '/logs'].includes(url.pathname) || c.req.method === 'GET' && [root + '/gates', root + '/recovery'].includes(url.pathname))) return c.json({ error: 'Not found' }, 404);
  c.header('Cache-Control', 'private, no-store');
  return c.json({ error: 'cloud_pipeline_retired' }, 410);
}
/** Bound streaming bytes, including requests without a truthful Content-Length. */
export async function readPackageCdRunnerJson<T>(request: Request, parse: (text: string) => T): Promise<T> {
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))throw Error('Invalid report');
  if(Number(request.headers.get('content-length'))>65536)throw RangeError('Too large');
  const reader=request.body?.getReader();
  if(!reader)throw Error('Missing report');
  const chunks:Uint8Array[]= [];let bytes=0;
  try {
    for(;;){const value=await reader.read();if(value.done)break;bytes+=value.value.byteLength;if(bytes>65536)throw RangeError('Too large');chunks.push(value.value);}
  } finally {await reader.cancel();reader.releaseLock();}
  const body=new Uint8Array(bytes);let offset=0;
  for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
  return parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
}

export async function readPackageCdRunnerReport(request: Request) {
  return readPackageCdRunnerJson(request, parsePackageCdRunnerReport);
}
