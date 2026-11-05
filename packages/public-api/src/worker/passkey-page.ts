import { AUTHENTICATION_SECURITY_ICON_SVG, AUTHENTICATION_DIALOG_CSS } from '@aglit-ai/types';
/** No account/session secrets enter this document; the browser ticket stays in the fragment. */
export function passkeyPage(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit · Passkey verification</title><style nonce="${nonce}">${AUTHENTICATION_DIALOG_CSS}</style></head><body class="aglit-auth-page"><main class="aglit-auth-dialog"><div class="auth-icon">${AUTHENTICATION_SECURITY_ICON_SVG}</div><h1 id="title">Verify your passkey</h1><p id="message">Continue to finish signing in to Aglit.</p><div class="auth-actions"><button id="continue">Continue</button></div></main><script nonce="${nonce}">
const ticket=location.hash.slice(1),enrolling=new URLSearchParams(location.search).get('mode')==='enroll';history.replaceState(null,'',location.pathname);document.title=(enrolling?'Enable passkey verification':'Verify your passkey')+' · Aglit';
const button=document.getElementById('continue'),message=document.getElementById('message');
if(enrolling){document.getElementById('title').textContent='Enable passkey verification';message.textContent='Create a passkey to protect your Aglit account. You will need it after signing in. Add another passkey as a backup in account settings.';}
const decode=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
async function call(action,extra={}){const r=await fetch(location.pathname.replace(/page$/,'')+action,{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,...extra})});const data=await r.json();if(!r.ok)throw Error(data.error||'Unable to verify passkey.');return data;}
button.onclick=async()=>{button.disabled=true;try{
 if(!isSecureContext||!navigator.credentials)throw Error('Open this page in a browser that supports passkeys.');
 const {mode,options}=await call('options');options.challenge=decode(options.challenge);
 let credential;
 if(mode==='enroll'){document.getElementById('title').textContent='Enable passkey verification';options.user.id=decode(options.user.id);options.excludeCredentials=options.excludeCredentials.map(c=>({...c,id:decode(c.id)}));credential=await navigator.credentials.create({publicKey:options});}
 else{options.allowCredentials=options.allowCredentials.map(c=>({...c,id:decode(c.id)}));credential=await navigator.credentials.get({publicKey:options});}
 if(!credential)throw Error('Passkey verification was canceled.');
 const r=credential.response;const response={clientDataJSON:encode(r.clientDataJSON)};
 if(mode==='enroll'){response.attestationObject=encode(r.attestationObject);response.transports=r.getTransports?r.getTransports():[];}
 else{response.authenticatorData=encode(r.authenticatorData);response.signature=encode(r.signature);response.userHandle=r.userHandle?encode(r.userHandle):null;}
 await call('verify',{credential:{id:credential.id,rawId:encode(credential.rawId),type:credential.type,response,clientExtensionResults:credential.getClientExtensionResults(),authenticatorAttachment:credential.authenticatorAttachment}});
 message.textContent=mode==='enroll'?'Passkey verification is enabled. Return to Aglit. Add another passkey in account settings as a backup.':'Verified. Return to Aglit to continue.';button.hidden=true;
 }catch(error){message.textContent=error.message;button.disabled=false;}};
</script></body></html>`;
}
