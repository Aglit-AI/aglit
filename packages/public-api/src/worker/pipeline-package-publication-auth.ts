import { parsePackagePublicationRequest, type PackagePublicationRequest } from '../../../../scripts/deploy/package-publication.cjs';
import contract from '../../../../scripts/deploy/package-publication-mac-auth.schema.json';

type Env = { PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN?: string; PIPELINE_RUNNER_TOKEN?: string; PIPELINE_BUILD_TOKEN?: string; PIPELINE_INGRESS_TOKEN?: string };
type Principal = Readonly<{ scope: 'mac-package-publisher'; body: Readonly<PackagePublicationRequest> | Readonly<{ action: 'package-publication-ready' }> }>;
const policy = contract['x-aglit-auth'];
const tokenPattern = new RegExp(contract.$defs.credential.properties.token.pattern);
const checked = new WeakMap<Request, { secret: string | undefined; independent: boolean; result: Promise<Principal | null> }>();

/** A separate, request-bound principal. It never enters generic runner/socket authentication. */
export function macPackagePublicationPrincipal(request: Request, env: Env): Promise<Principal | null> {
  const secret = env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN;
  const independent=secret!==undefined&&![env.PIPELINE_RUNNER_TOKEN,env.PIPELINE_BUILD_TOKEN,env.PIPELINE_INGRESS_TOKEN].includes(secret);
  const previous = checked.get(request);
  if (previous && previous.secret === secret && previous.independent===independent) return previous.result;
  const result = independent?authenticate(request, secret):Promise.resolve(null);
  checked.set(request, { secret, independent, result });
  return result;
}

async function authenticate(request: Request, secret: string | undefined): Promise<Principal | null> {
  try {
    const url = new URL(request.url);
    if (url.origin !== 'https://pipelines.aglit.ai' || url.username || url.password || url.pathname !== policy.path || url.search ||
        request.method !== policy.method || request.headers.has('Upgrade') ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '') ||
        typeof secret !== 'string' || !tokenPattern.test(secret)) return null;
    const supplied = request.headers.get('Authorization');
    if (!supplied || !/^Bearer [A-Za-z0-9_-]{43}$/.test(supplied)) return null;
    const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const [a,b] = await Promise.all([digest(supplied), digest('Bearer ' + secret)]);
    let difference = 0; for (let i=0;i<a.length;i++) difference |= a[i]^b[i];
    if (difference) return null;
    const length = request.headers.get('Content-Length');
    if (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) || Number(length) > policy.maximumBytes)) return null;
    const reader = request.body?.getReader(); if (!reader) return null;
    const chunks: Uint8Array[] = []; let bytes = 0;
    const deadline=Date.now()+policy.maximumMilliseconds;
    try {
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const remaining=deadline-Date.now();if(remaining<=0){void reader.cancel().catch(()=>{});return null;}
        const part=await Promise.race([reader.read(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('bounded-publication-body')),remaining);})]).finally(()=>clearTimeout(timer));
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > policy.maximumBytes) { void reader.cancel().catch(()=>{}); return null; }
        chunks.push(part.value);
      }
    } finally { void reader.cancel().catch(()=>{}); reader.releaseLock(); }
    const data = new Uint8Array(bytes); let offset=0;
    for (const chunk of chunks) { data.set(chunk, offset); offset+=chunk.length; }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    // The existing parser closes every field and action. Reject duplicate JSON keys as well.
    const keys = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g) ?? [], stack: (Set<string>|null)[]=[];
    for (let i=0;i<keys.length;i++) {
      const value=keys[i];
      if(value==='{')stack.push(new Set()); else if(value==='[')stack.push(null);
      else if(value==='}'||value===']')stack.pop();
      else if(value.startsWith('"')&&keys[i+1]===':') { const set=stack.at(-1), key=JSON.parse(value); if(!set||set.has(key))return null;set.add(key); }
    }
    const value=JSON.parse(text);
    if(value?.action==='package-publication-ready'){
      if(Array.isArray(value)||Object.keys(value).length!==1)return null;
      return Object.freeze({scope:'mac-package-publisher',body:Object.freeze({action:'package-publication-ready'})});
    }
    const body = parsePackagePublicationRequest(value);
    if (body.binding.platform !== 'mac') return null;
    return Object.freeze({ scope: 'mac-package-publisher', body });
  } catch { return null; }
}
