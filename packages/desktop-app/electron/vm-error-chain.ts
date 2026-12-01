/** Diagnostic-only description of a VM startup error and its causes.
 * Writes to the local app log so the actual failing step is visible. Key
 * material, long tokens and secret-looking assignments are redacted; this
 * text is never shown in the UI or sent to a server. */
export function describeVmErrorChain(error:unknown, maxDepth=6):string {
  const parts:string[]=[];
  let current:unknown=error;
  for(let depth=0;depth<maxDepth&&current!==undefined&&current!==null;depth++){
    const value=current instanceof Error?`${current.name}: ${current.message}`
      :typeof current==='string'?current:(()=>{try{return JSON.stringify(current)}catch{return String(current)}})();
    const code=current instanceof Error&&typeof (current as NodeJS.ErrnoException).code==='string'?` [${(current as NodeJS.ErrnoException).code}]`:'';
    parts.push(redact(value).slice(0,400)+code);
    current=current instanceof Error?(current as Error&{cause?:unknown}).cause:undefined;
  }
  return parts.join(' <- caused by: ');
}

/** A VM setup failure whose message is safe and useful to show the person,
 * such as a disk shortfall. Everything else stays diagnostic-only. */
export class VmUserFacingError extends Error {
  readonly userFacing = true;
  constructor(message:string) { super(message); this.name = 'VmUserFacingError'; }
}

/** First user-facing message in the cause chain, if any. */
export function userFacingVmMessage(error:unknown, maxDepth=6):string|undefined {
  let current:unknown=error;
  for(let depth=0;depth<maxDepth&&current instanceof Error;depth++){
    if((current as Partial<VmUserFacingError>).userFacing===true)return current.message;
    current=(current as Error&{cause?:unknown}).cause;
  }
  return undefined;
}

function redact(text:string):string {
  return text
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g,'[redacted key]')
    .replace(/\bssh-(?:ed25519|rsa)\s+\S+/g,'[redacted key]')
    .replace(/\b(password|passwd|secret|token|pin|code|credential|authorization)(\s*[=:]\s*)\S+/gi,'$1$2[redacted]')
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g,'[redacted]');
}
